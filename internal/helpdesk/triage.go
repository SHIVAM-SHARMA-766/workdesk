package helpdesk

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// TriageConfig describes groups and routing rules as data, so a whole setup
// can be applied (and re-applied) from a file: `workdesk rules apply -f x.json`.
// Groups are matched by (project key, name) and rules by name; existing ones
// are updated, nothing is deleted.
type TriageConfig struct {
	Projects []struct {
		Key    string `json:"key"`
		Name   string `json:"name,omitempty"` // optional rename
		Groups []struct {
			Name        string `json:"name"`
			Color       string `json:"color,omitempty"`
			Description string `json:"description,omitempty"`
		} `json:"groups"`
	} `json:"projects"`
	Rules []struct {
		Name       string      `json:"name"`
		Mailbox    string      `json:"mailbox,omitempty"` // email; empty = all mailboxes
		MatchAny   bool        `json:"match_any,omitempty"`
		Stop       bool        `json:"stop,omitempty"`
		Conditions []Condition `json:"conditions"`
		Actions    []struct {
			Type  string `json:"type"`
			Value string `json:"value,omitempty"`
			Group string `json:"group,omitempty"` // "KEY/Group name" for set_group
		} `json:"actions"`
	} `json:"rules"`
}

func (s *Service) ApplyTriage(ctx context.Context, cfg TriageConfig) (groups, rules int, err error) {
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		groupIDs := map[string]int64{}
		for _, p := range cfg.Projects {
			var pid int64
			if err := tx.QueryRow(ctx, `SELECT id FROM ticket_projects WHERE key=$1`, strings.ToUpper(p.Key)).Scan(&pid); err != nil {
				return fmt.Errorf("project %s: %w", p.Key, err)
			}
			if p.Name != "" {
				if _, err := tx.Exec(ctx, `UPDATE ticket_projects SET name=$2 WHERE id=$1`, pid, p.Name); err != nil {
					return err
				}
			}
			for i, g := range p.Groups {
				color := g.Color
				if !hexColor.MatchString(color) {
					color = "#64748b"
				}
				var gid int64
				err := tx.QueryRow(ctx, `INSERT INTO ticket_groups (project_id, name, color, description, position) VALUES ($1,$2,$3,$4,$5)
					ON CONFLICT (project_id, lower(name)) DO UPDATE SET color=EXCLUDED.color, description=EXCLUDED.description, position=EXCLUDED.position
					RETURNING id`, pid, strings.TrimSpace(g.Name), color, g.Description, i).Scan(&gid)
				if err != nil {
					return fmt.Errorf("group %s/%s: %w", p.Key, g.Name, err)
				}
				groupIDs[strings.ToUpper(p.Key)+"/"+strings.ToLower(strings.TrimSpace(g.Name))] = gid
				groups++
			}
		}
		for pos, rc := range cfg.Rules {
			r := Rule{Name: rc.Name, Enabled: true, Position: pos, MatchAny: rc.MatchAny, Stop: rc.Stop, Conditions: rc.Conditions}
			if rc.Mailbox != "" {
				var mid int64
				if err := tx.QueryRow(ctx, `SELECT id FROM mailboxes WHERE lower(email)=lower($1)`, rc.Mailbox).Scan(&mid); err != nil {
					return fmt.Errorf("rule %q: mailbox %s: %w", rc.Name, rc.Mailbox, err)
				}
				r.MailboxID = &mid
			}
			for _, a := range rc.Actions {
				act := Action{Type: a.Type, Value: a.Value}
				if a.Type == "set_group" && a.Group != "" {
					k, name, _ := strings.Cut(a.Group, "/")
					gid, ok := groupIDs[strings.ToUpper(k)+"/"+strings.ToLower(strings.TrimSpace(name))]
					if !ok {
						if err := tx.QueryRow(ctx, `SELECT g.id FROM ticket_groups g JOIN ticket_projects p ON p.id=g.project_id
							WHERE p.key=$1 AND lower(g.name)=lower($2)`, strings.ToUpper(k), strings.TrimSpace(name)).Scan(&gid); err != nil {
							return fmt.Errorf("rule %q: group %s not found", rc.Name, a.Group)
						}
					}
					act.Value = strconv.FormatInt(gid, 10)
				}
				r.Actions = append(r.Actions, act)
			}
			if err := r.validate(); err != nil {
				return fmt.Errorf("rule %q: %w", rc.Name, err)
			}
			cond, _ := json.Marshal(r.Conditions)
			act, _ := json.Marshal(r.Actions)
			tag, err := tx.Exec(ctx, `UPDATE automation_rules SET enabled=true, position=$2, mailbox_id=$3, match_any=$4, conditions=$5, actions=$6, stop=$7
				WHERE name=$1`, r.Name, r.Position, r.MailboxID, r.MatchAny, cond, act, r.Stop)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				if _, err := tx.Exec(ctx, `INSERT INTO automation_rules (name, enabled, position, mailbox_id, match_any, conditions, actions, stop)
					VALUES ($1,true,$2,$3,$4,$5,$6,$7)`, r.Name, r.Position, r.MailboxID, r.MatchAny, cond, act, r.Stop); err != nil {
					return err
				}
			}
			rules++
		}
		return nil
	})
	return groups, rules, err
}

// RunAllRulesOnExisting re-triages existing tickets with every enabled rule,
// in order and honouring "stop", exactly as if each first mail arrived now.
// onlyUngrouped limits it to tickets nobody has sorted yet.
func (s *Service) RunAllRulesOnExisting(ctx context.Context, onlyUngrouped bool) (matched int, err error) {
	rules, err := loadRules(ctx, s.DB, "email")
	if err != nil {
		return 0, err
	}
	where := ""
	if onlyUngrouped {
		where = "AND t.group_id IS NULL"
	}
	cands, err := s.ruleCandidates(ctx, where)
	if err != nil {
		return 0, err
	}
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		for _, c := range cands {
			hit := false
			for _, r := range rules {
				if !r.matches(c.f, c.mailbox) {
					continue
				}
				if err := runRule(ctx, tx, r, c.id, true); err != nil {
					return err
				}
				hit = true
				if r.Stop {
					break
				}
			}
			if hit {
				matched++
			}
		}
		return nil
	})
	return matched, err
}

type ruleCand struct {
	id, mailbox int64
	f           msgFacts
}

// ruleCandidates loads each ticket's first inbound message as rule facts.
func (s *Service) ruleCandidates(ctx context.Context, where string) ([]ruleCand, error) {
	rows, err := s.DB.Query(ctx, `SELECT t.id, t.mailbox_id, mb.email, m.from_name, m.from_email, m.to_addrs, m.cc_addrs, m.subject, m.text_body, m.gmail_category
		FROM tickets t JOIN mailboxes mb ON mb.id = t.mailbox_id
		JOIN LATERAL (SELECT * FROM messages WHERE ticket_id = t.id AND direction = 'in' ORDER BY sent_at, id LIMIT 1) m ON true
		WHERE t.deleted_at IS NULL `+where+` ORDER BY t.id DESC LIMIT 5000`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ruleCand
	for rows.Next() {
		var c ruleCand
		var mbEmail, fromName, fromEmail, subject, text, cat string
		var toJ, ccJ []byte
		if err := rows.Scan(&c.id, &c.mailbox, &mbEmail, &fromName, &fromEmail, &toJ, &ccJ, &subject, &text, &cat); err != nil {
			return nil, err
		}
		var to, cc []Address
		_ = json.Unmarshal(toJ, &to)
		_ = json.Unmarshal(ccJ, &cc)
		p := &Parsed{From: Address{Name: fromName, Email: fromEmail}, To: to, Cc: cc, Subject: subject, Text: text, Category: cat}
		c.f = factsFor(&Mailbox{Email: mbEmail}, p)
		out = append(out, c)
	}
	return out, rows.Err()
}

// PreviewRule reports which existing tickets a rule would match, without
// changing anything (used by the rule editor's "Preview").
func (s *Service) PreviewRule(ctx context.Context, r Rule) (int, []TicketRef, error) {
	r.Enabled = true
	cands, err := s.ruleCandidates(ctx, "")
	if err != nil {
		return 0, nil, err
	}
	var ids []int64
	for _, c := range cands {
		if r.matches(c.f, c.mailbox) {
			ids = append(ids, c.id)
		}
	}
	sample := []TicketRef{}
	if len(ids) > 0 {
		lim := ids
		if len(lim) > 8 {
			lim = lim[:8]
		}
		rows, err := s.DB.Query(ctx, `SELECT id, subject, requester_email FROM tickets WHERE id = ANY($1) ORDER BY last_message_at DESC`, lim)
		if err != nil {
			return 0, nil, err
		}
		sample, err = pgx.CollectRows(rows, pgx.RowToStructByPos[TicketRef])
		if err != nil {
			return 0, nil, err
		}
	}
	return len(ids), sample, nil
}

type TicketRef struct {
	ID        int64  `json:"id"`
	Subject   string `json:"subject"`
	Requester string `json:"requester"`
}
