package helpdesk

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Automation rules run on every inbound message, inside the ingest transaction,
// in position order. A rule matches when all its conditions match.

type Condition struct {
	Field string `json:"field"` // from | to | subject | body | mailbox
	Op    string `json:"op"`    // contains | not_contains | contains_any | equals | starts_with | ends_with
	Value string `json:"value"`
}

type Action struct {
	Type  string `json:"type"`  // set_group | set_project | add_tag | set_priority | set_status | mark_read
	Value string `json:"value"` // group/project/tag id, priority, status; empty for mark_read
}

type Rule struct {
	ID         int64       `json:"id"`
	Name       string      `json:"name"`
	Enabled    bool        `json:"enabled"`
	Position   int         `json:"position"`
	MailboxID  *int64      `json:"mailbox_id"`
	MatchAny   bool        `json:"match_any"` // any condition instead of all
	Conditions []Condition `json:"conditions"`
	Actions    []Action    `json:"actions"`
	Stop       bool        `json:"stop"`
	Hits       int64       `json:"hits"`
	LastHitAt  *time.Time  `json:"last_hit_at"`
	CreatedAt  time.Time   `json:"created_at"`
}

var (
	condFields = map[string]bool{"from": true, "to": true, "subject": true, "body": true, "mailbox": true}
	condOps    = map[string]bool{"contains": true, "not_contains": true, "equals": true, "starts_with": true, "ends_with": true, "contains_any": true}
	ruleStatus = map[string]bool{"open": true, "pending": true, "resolved": true, "closed": true, "spam": true}
)

func (r *Rule) validate() error {
	r.Name = strings.TrimSpace(r.Name)
	if r.Name == "" || len([]rune(r.Name)) > 100 {
		return badRequest("Rule name must be 1–100 characters.")
	}
	if len(r.Conditions) == 0 || len(r.Conditions) > 10 {
		return badRequest("A rule needs 1–10 conditions.")
	}
	for _, c := range r.Conditions {
		if !condFields[c.Field] || !condOps[c.Op] || strings.TrimSpace(c.Value) == "" {
			return badRequest(fmt.Sprintf("Invalid condition: %s %s %q.", c.Field, c.Op, c.Value))
		}
	}
	if len(r.Actions) == 0 || len(r.Actions) > 10 {
		return badRequest("A rule needs 1–10 actions.")
	}
	for _, a := range r.Actions {
		switch a.Type {
		case "add_tag":
			if _, err := strconv.ParseInt(a.Value, 10, 64); err != nil {
				return badRequest("add_tag needs a tag id.")
			}
		case "set_priority":
			if !validPriority[a.Value] {
				return badRequest("Unknown priority " + a.Value + ".")
			}
		case "set_status":
			if !ruleStatus[a.Value] {
				return badRequest("Unknown status " + a.Value + ".")
			}
		case "set_group", "set_project":
			if _, err := strconv.ParseInt(a.Value, 10, 64); err != nil {
				return badRequest(a.Type + " needs an id.")
			}
		case "mark_read":
		default:
			return badRequest("Unknown action " + a.Type + ".")
		}
	}
	return nil
}

// msgFacts is what conditions are evaluated against (all lower-case).
type msgFacts struct{ from, to, subject, body, mailbox string }

func factsFor(mb *Mailbox, p *Parsed) msgFacts {
	var to []string
	for _, a := range append(append([]Address{}, p.To...), p.Cc...) {
		to = append(to, a.Email)
	}
	return msgFacts{
		from:    strings.ToLower(p.From.Name + " <" + p.From.Email + ">"),
		to:      strings.ToLower(strings.Join(to, ", ")),
		subject: strings.ToLower(p.Subject),
		body:    strings.ToLower(p.Text),
		mailbox: strings.ToLower(mb.Email),
	}
}

func (c Condition) match(f msgFacts) bool {
	var hay string
	switch c.Field {
	case "from":
		hay = f.from
	case "to":
		hay = f.to
	case "subject":
		hay = f.subject
	case "body":
		hay = f.body
	case "mailbox":
		hay = f.mailbox
	}
	v := strings.ToLower(strings.TrimSpace(c.Value))
	switch c.Op {
	case "contains":
		return strings.Contains(hay, v)
	case "not_contains":
		return !strings.Contains(hay, v)
	case "contains_any":
		for _, part := range strings.Split(v, ",") {
			if p := strings.TrimSpace(part); p != "" && strings.Contains(hay, p) {
				return true
			}
		}
		return false
	case "equals":
		// For addresses, "equals" compares the bare email too.
		return hay == v || (c.Field == "from" && strings.HasSuffix(hay, "<"+v+">"))
	case "starts_with":
		return strings.HasPrefix(hay, v)
	case "ends_with":
		// "from ends_with @linkedin.com" should look at the address, not the closing ">".
		return strings.HasSuffix(strings.TrimSuffix(hay, ">"), v)
	}
	return false
}

func (r *Rule) matches(f msgFacts, mailboxID int64) bool {
	if !r.Enabled || (r.MailboxID != nil && *r.MailboxID != mailboxID) {
		return false
	}
	for _, c := range r.Conditions {
		if c.match(f) == r.MatchAny {
			return r.MatchAny // first hit decides "any"; first miss decides "all"
		}
	}
	return !r.MatchAny
}

const ruleCols = `id, name, enabled, position, mailbox_id, match_any, conditions, actions, stop, hits, last_hit_at, created_at`

func scanRule(row pgx.Row) (Rule, error) {
	var r Rule
	var cond, act []byte
	err := row.Scan(&r.ID, &r.Name, &r.Enabled, &r.Position, &r.MailboxID, &r.MatchAny, &cond, &act, &r.Stop, &r.Hits, &r.LastHitAt, &r.CreatedAt)
	if err == nil {
		_ = json.Unmarshal(cond, &r.Conditions)
		_ = json.Unmarshal(act, &r.Actions)
	}
	return r, err
}

func loadRules(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}) ([]Rule, error) {
	rows, err := q.Query(ctx, `SELECT `+ruleCols+` FROM automation_rules ORDER BY position, id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Rule, error) { return scanRule(r) })
}

// applyRules runs inside the ingest transaction for an inbound message.
// Routing actions (set_group, set_project) only act when the message opens a
// new ticket, so a reply never undoes a manual transfer; the rest act on
// every inbound message.
func applyRules(ctx context.Context, tx pgx.Tx, mb *Mailbox, ticketID int64, p *Parsed, created bool) error {
	rules, err := loadRules(ctx, tx)
	if err != nil {
		return err
	}
	f := factsFor(mb, p)
	for _, r := range rules {
		if !r.matches(f, mb.ID) {
			continue
		}
		if err := runRule(ctx, tx, r, ticketID, created); err != nil {
			return err
		}
		if r.Stop {
			break
		}
	}
	return nil
}

func runRule(ctx context.Context, tx pgx.Tx, r Rule, ticketID int64, routing bool) error {
	for _, a := range r.Actions {
		if err := applyAction(ctx, tx, ticketID, a, routing); err != nil {
			return fmt.Errorf("rule %q action %s: %w", r.Name, a.Type, err)
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE automation_rules SET hits = hits + 1, last_hit_at = now() WHERE id=$1`, r.ID); err != nil {
		return err
	}
	return activity.Record(ctx, tx, "ticket", ticketID, "automation_applied", map[string]any{"rule": r.Name, "rule_id": r.ID})
}

func applyAction(ctx context.Context, tx pgx.Tx, ticketID int64, a Action, routing bool) error {
	var err error
	switch a.Type {
	case "set_group":
		if routing { // a group implies its project
			_, err = tx.Exec(ctx, `UPDATE tickets t SET group_id = g.id, project_id = g.project_id, updated_at = now()
				FROM ticket_groups g WHERE t.id=$1 AND g.id=$2::bigint`, ticketID, a.Value)
		}
	case "set_project":
		if routing {
			_, err = tx.Exec(ctx, `UPDATE tickets SET project_id = p.id,
				group_id = CASE WHEN group_id IN (SELECT id FROM ticket_groups WHERE project_id = p.id) THEN group_id END, updated_at = now()
				FROM ticket_projects p WHERE tickets.id=$1 AND p.id=$2::bigint`, ticketID, a.Value)
		}
	case "add_tag":
		_, err = tx.Exec(ctx, `INSERT INTO entity_tags (tag_id, entity_type, entity_id)
			SELECT $1::bigint, 'ticket', $2 WHERE EXISTS (SELECT 1 FROM tags WHERE id=$1::bigint) ON CONFLICT DO NOTHING`, a.Value, ticketID)
	case "set_priority":
		_, err = tx.Exec(ctx, `UPDATE tickets SET priority=$2,
			sla_due_at = CASE WHEN sla_due_at IS NULL THEN NULL
			                  ELSE coalesce(last_inbound_at, created_at) + `+fmt.Sprintf(slaIntervalSQL, "$2")+` END
			WHERE id=$1`, ticketID, a.Value)
	case "set_status":
		_, err = tx.Exec(ctx, `UPDATE tickets SET status=$2, snoozed_until=NULL,
			sla_due_at = CASE WHEN $2 IN ('resolved','closed','spam') THEN NULL ELSE sla_due_at END WHERE id=$1`, ticketID, a.Value)
	case "mark_read":
		_, err = tx.Exec(ctx, `UPDATE tickets SET unread=false WHERE id=$1`, ticketID)
	}
	return err
}

// RunRuleOnExisting applies one rule to tickets already in the system, judged
// by each ticket's first inbound message. Routing actions are included: the
// person asked for it explicitly. Returns how many tickets matched.
func (s *Service) RunRuleOnExisting(ctx context.Context, ruleID int64, openOnly bool) (int, error) {
	r, err := scanRule(s.DB.QueryRow(ctx, `SELECT `+ruleCols+` FROM automation_rules WHERE id=$1`, ruleID))
	if err != nil {
		return 0, err
	}
	r.Enabled = true // running a paused rule by hand is allowed
	where := ""
	if openOnly {
		where = "AND t.status NOT IN ('resolved','closed','spam')"
	}
	rows, err := s.DB.Query(ctx, `SELECT t.id, t.mailbox_id, mb.email, m.from_name, m.from_email, m.to_addrs, m.cc_addrs, m.subject, m.text_body
		FROM tickets t JOIN mailboxes mb ON mb.id = t.mailbox_id
		JOIN LATERAL (SELECT * FROM messages WHERE ticket_id = t.id AND direction = 'in' ORDER BY sent_at, id LIMIT 1) m ON true
		WHERE true `+where+` ORDER BY t.id DESC LIMIT 5000`)
	if err != nil {
		return 0, err
	}
	type cand struct {
		id, mailbox int64
		f           msgFacts
	}
	var cands []cand
	for rows.Next() {
		var c cand
		var mbEmail, fromName, fromEmail, subject, text string
		var toJ, ccJ []byte
		if err := rows.Scan(&c.id, &c.mailbox, &mbEmail, &fromName, &fromEmail, &toJ, &ccJ, &subject, &text); err != nil {
			rows.Close()
			return 0, err
		}
		var to, cc []Address
		_ = json.Unmarshal(toJ, &to)
		_ = json.Unmarshal(ccJ, &cc)
		p := &Parsed{From: Address{Name: fromName, Email: fromEmail}, To: to, Cc: cc, Subject: subject, Text: text}
		c.f = factsFor(&Mailbox{Email: mbEmail}, p)
		cands = append(cands, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	n := 0
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		for _, c := range cands {
			if !r.matches(c.f, c.mailbox) {
				continue
			}
			if err := runRule(ctx, tx, r, c.id, true); err != nil {
				return err
			}
			n++
		}
		return nil
	})
	return n, err
}

// --- HTTP ---

func (h *Handler) listRules(w http.ResponseWriter, r *http.Request) {
	rules, err := loadRules(r.Context(), h.Svc.DB)
	if err != nil {
		fail(w, r, err)
		return
	}
	if rules == nil {
		rules = []Rule{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": rules})
}

func (h *Handler) saveRule(w http.ResponseWriter, r *http.Request) {
	var in Rule
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	if err := in.validate(); err != nil {
		fail(w, r, err)
		return
	}
	cond, _ := json.Marshal(in.Conditions)
	act, _ := json.Marshal(in.Actions)
	var row pgx.Row
	status := http.StatusCreated
	if r.PathValue("id") == "" {
		row = h.Svc.DB.QueryRow(r.Context(), `INSERT INTO automation_rules (name, enabled, position, mailbox_id, conditions, actions, stop, match_any)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING `+ruleCols, in.Name, in.Enabled, in.Position, in.MailboxID, cond, act, in.Stop, in.MatchAny)
	} else {
		id, err := pathID(r, "id")
		if err != nil {
			fail(w, r, err)
			return
		}
		status = http.StatusOK
		row = h.Svc.DB.QueryRow(r.Context(), `UPDATE automation_rules SET name=$2, enabled=$3, position=$4, mailbox_id=$5,
			conditions=$6, actions=$7, stop=$8, match_any=$9 WHERE id=$1 RETURNING `+ruleCols, id, in.Name, in.Enabled, in.Position, in.MailboxID, cond, act, in.Stop, in.MatchAny)
	}
	rule, err := scanRule(row)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, status, rule)
}

func (h *Handler) deleteRule(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	tag, err := h.Svc.DB.Exec(r.Context(), `DELETE FROM automation_rules WHERE id=$1`, id)
	if err != nil {
		fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		fail(w, r, httpx.ErrNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) runRule(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in struct {
		OpenOnly bool `json:"open_only"`
	}
	if r.ContentLength != 0 {
		if err := httpx.Decode(w, r, &in); err != nil {
			fail(w, r, err)
			return
		}
	}
	n, err := h.Svc.RunRuleOnExisting(r.Context(), id, in.OpenOnly)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"matched": n})
}
