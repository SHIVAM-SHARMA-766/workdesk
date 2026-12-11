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

// Automation rules run on one of three triggers:
//   - email:  every inbound message, inside the ingest transaction;
//   - update: after a ticket changes (status, priority, assignee, group,
//     project, tag, note, reply), inside that change's transaction;
//   - time:   on a schedule, once per ticket until the conditions stop matching.
// Rules of a trigger run in position order; Stop skips the later ones.

type Condition struct {
	Field string `json:"field"` // email: from | to | subject | body | mailbox | category; ticket: see ticketCondFields; time: see timeCondFields
	Op    string `json:"op"`    // text: contains | not_contains | contains_any | equals | starts_with | ends_with; sets: is | is_not; time: gt | lt
	Value string `json:"value"`
}

type Action struct {
	Type  string `json:"type"`           // set_group | set_group_by_name | set_project | add_tag | set_priority | set_status | mark_read | assign | assign_round_robin | assign_team | set_field | notify | add_note | email_requester
	Value string `json:"value"`          // group/project/tag/person id, priority, status; person ids "3,7,9" for round-robin; notify: "assignee,team,7"; email: subject
	Text  string `json:"text,omitempty"` // notify message, note body, email body (placeholders allowed)
}

// Event is what an update rule reacts to; From/To narrow it ("" = any).
type Event struct {
	Type string `json:"type"` // status | priority | assignee | group | project | tag_added | note_added | agent_replied | customer_replied
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
}

type Rule struct {
	ID         int64       `json:"id"`
	Name       string      `json:"name"`
	Enabled    bool        `json:"enabled"`
	Position   int         `json:"position"`
	MailboxID  *int64      `json:"mailbox_id"`
	MatchAny   bool        `json:"match_any"` // any condition instead of all
	Trigger    string      `json:"trigger"`   // email | update | time
	Events     []Event     `json:"events"`    // update rules: any of these
	Performer  string      `json:"performer"` // update rules: any | agent | customer | system
	Conditions []Condition `json:"conditions"`
	Actions    []Action    `json:"actions"`
	Stop       bool        `json:"stop"`
	Hits       int64       `json:"hits"`
	LastHitAt  *time.Time  `json:"last_hit_at"`
	CreatedAt  time.Time   `json:"created_at"`
}

var (
	condFields = map[string]bool{"from": true, "to": true, "subject": true, "body": true, "mailbox": true, "category": true}
	condOps    = map[string]bool{"contains": true, "not_contains": true, "equals": true, "starts_with": true, "ends_with": true, "contains_any": true}
	ruleStatus = map[string]bool{"open": true, "pending": true, "resolved": true, "closed": true, "spam": true}
	triggers   = map[string]bool{"email": true, "update": true, "time": true}
	performers = map[string]bool{"any": true, "agent": true, "customer": true, "system": true}
	eventTypes = map[string]bool{"status": true, "priority": true, "assignee": true, "group": true, "project": true,
		"tag_added": true, "note_added": true, "agent_replied": true, "customer_replied": true}
)

func (r *Rule) validate() error {
	r.Name = strings.TrimSpace(r.Name)
	if r.Name == "" || len([]rune(r.Name)) > 100 {
		return badRequest("Rule name must be 1–100 characters.")
	}
	if r.Trigger == "" {
		r.Trigger = "email"
	}
	if r.Performer == "" {
		r.Performer = "any"
	}
	if !triggers[r.Trigger] {
		return badRequest("Unknown trigger " + r.Trigger + ".")
	}
	if !performers[r.Performer] {
		return badRequest("Unknown performer " + r.Performer + ".")
	}
	if r.Trigger != "update" {
		r.Events, r.Performer = nil, "any"
	}
	switch r.Trigger {
	case "email":
		if len(r.Conditions) == 0 || len(r.Conditions) > 10 {
			return badRequest("A rule needs 1–10 conditions.")
		}
		for _, c := range r.Conditions {
			if !condFields[c.Field] || !condOps[c.Op] || strings.TrimSpace(c.Value) == "" {
				return badRequest(fmt.Sprintf("Invalid condition: %s %s %q.", c.Field, c.Op, c.Value))
			}
		}
	case "update":
		if len(r.Events) == 0 || len(r.Events) > 10 {
			return badRequest("Pick 1–10 events the rule reacts to.")
		}
		for _, e := range r.Events {
			if !eventTypes[e.Type] {
				return badRequest("Unknown event " + e.Type + ".")
			}
		}
		if len(r.Conditions) > 10 {
			return badRequest("A rule takes up to 10 conditions.")
		}
		for _, c := range r.Conditions {
			if err := checkTicketCond(c, false); err != nil {
				return err
			}
		}
	case "time":
		if len(r.Conditions) == 0 || len(r.Conditions) > 10 {
			return badRequest("A rule needs 1–10 conditions.")
		}
		timed := false
		for _, c := range r.Conditions {
			if err := checkTicketCond(c, true); err != nil {
				return err
			}
			timed = timed || timeCondFields[c.Field]
		}
		if !timed {
			return badRequest("A scheduled rule needs at least one time condition, such as “hours since created”.")
		}
	}
	if len(r.Actions) == 0 || len(r.Actions) > 10 {
		return badRequest("A rule needs 1–10 actions.")
	}
	for i := range r.Actions {
		if err := r.Actions[i].check(); err != nil {
			return err
		}
		if r.Actions[i].Value == "me" {
			return badRequest("A rule runs on its own: pick a person to assign to.")
		}
	}
	return nil
}

// check validates one action (rules and scenarios share most of them).
func (a *Action) check() error {
	a.Text = strings.TrimSpace(a.Text)
	if a.Type != "notify" && a.Type != "add_note" && a.Type != "email_requester" {
		a.Text = ""
	}
	switch a.Type {
	case "add_tag", "remove_tag":
		if _, err := strconv.ParseInt(a.Value, 10, 64); err != nil {
			return badRequest(a.Type + " needs a tag id.")
		}
	case "set_priority":
		if !validPriority[a.Value] {
			return badRequest("Unknown priority " + a.Value + ".")
		}
	case "set_status":
		if _, custom := customStatusID(a.Value); !ruleStatus[a.Value] && !custom {
			return badRequest("Unknown status " + a.Value + ".")
		}
	case "set_group", "set_project":
		if _, err := strconv.ParseInt(a.Value, 10, 64); err != nil {
			return badRequest(a.Type + " needs an id.")
		}
	case "set_group_by_name":
		if strings.TrimSpace(a.Value) == "" || len([]rune(a.Value)) > 60 {
			return badRequest("set_group_by_name needs a group name.")
		}
	case "assign":
		if n, err := strconv.ParseInt(a.Value, 10, 64); (err != nil || n <= 0) && a.Value != "me" {
			return badRequest("Assign needs a person.")
		}
	case "assign_round_robin":
		ids := personIDs(a.Value)
		if len(ids) < 2 || len(ids) > 50 {
			return badRequest("Round-robin needs 2–50 people.")
		}
	case "assign_team":
		if n, err := strconv.ParseInt(a.Value, 10, 64); err != nil || n <= 0 {
			return badRequest("Pick a team to share tickets among.")
		}
	case "set_field":
		k, v, ok := strings.Cut(a.Value, "=")
		if _, err := strconv.ParseInt(k, 10, 64); err != nil || !ok || strings.TrimSpace(v) == "" {
			return badRequest("Set field needs a field and a value.")
		}
	case "notify":
		parts := strings.Split(a.Value, ",")
		if strings.TrimSpace(a.Value) == "" || len(parts) > 50 {
			return badRequest("Choose who to notify.")
		}
		for _, p := range parts {
			p = strings.TrimSpace(p)
			if n, err := strconv.ParseInt(p, 10, 64); p != "assignee" && p != "team" && (err != nil || n <= 0) {
				return badRequest("Choose who to notify.")
			}
		}
		if len([]rune(a.Text)) > 500 {
			return badRequest("A notification message is limited to 500 characters.")
		}
		return checkPlaceholders(a.Text)
	case "add_note":
		if a.Text == "" || len([]rune(a.Text)) > 5000 {
			return badRequest("Write the note (up to 5,000 characters).")
		}
		return checkPlaceholders(a.Text)
	case "email_requester":
		return checkTemplate(a.Value, a.Text)
	case "unassign", "mark_read":
	default:
		return badRequest("Unknown action " + a.Type + ".")
	}
	return nil
}

// msgFacts is what conditions are evaluated against (all lower-case).
type msgFacts struct{ from, to, subject, body, mailbox, category string }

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
		// Gmail tab; Primary when none (so "category is primary" works).
		category: map[bool]string{true: strings.ToLower(p.Category), false: "primary"}[p.Category != ""],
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
	case "category":
		hay = f.category
	}
	return textOp(c.Op, hay, c.Value, c.Field == "from")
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

const ruleCols = `id, name, enabled, position, mailbox_id, match_any, conditions, actions, stop, hits, last_hit_at, created_at, trigger, events, performer`

func scanRule(row pgx.Row) (Rule, error) {
	var r Rule
	var cond, act, evs []byte
	err := row.Scan(&r.ID, &r.Name, &r.Enabled, &r.Position, &r.MailboxID, &r.MatchAny, &cond, &act, &r.Stop, &r.Hits, &r.LastHitAt, &r.CreatedAt, &r.Trigger, &evs, &r.Performer)
	if err == nil {
		_ = json.Unmarshal(cond, &r.Conditions)
		_ = json.Unmarshal(act, &r.Actions)
		_ = json.Unmarshal(evs, &r.Events)
		if r.Conditions == nil {
			r.Conditions = []Condition{}
		}
		if r.Events == nil {
			r.Events = []Event{}
		}
	}
	return r, err
}

func loadRules(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, trigger string) ([]Rule, error) {
	rows, err := q.Query(ctx, `SELECT `+ruleCols+` FROM automation_rules WHERE $1 = '' OR trigger = $1 ORDER BY position, id`, trigger)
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
	rules, err := loadRules(ctx, tx, "email")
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
	// Assignment runs after routing, so access is judged on the final project.
	ordered := make([]Action, 0, len(r.Actions))
	for _, pass := range []bool{false, true} {
		for _, a := range r.Actions {
			if isAssign(a.Type) == pass {
				ordered = append(ordered, a)
			}
		}
	}
	for _, a := range ordered {
		var err error
		if isAssign(a.Type) {
			err = ruleAssign(ctx, tx, r, ticketID, a)
		} else {
			err = applyAction(ctx, tx, r, ticketID, a, routing)
		}
		if err != nil {
			return fmt.Errorf("rule %q action %s: %w", r.Name, a.Type, err)
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE automation_rules SET hits = hits + 1, last_hit_at = now() WHERE id=$1`, r.ID); err != nil {
		return err
	}
	return activity.Record(ctx, tx, "ticket", ticketID, "automation_applied", map[string]any{"rule": r.Name, "rule_id": r.ID})
}

func applyAction(ctx context.Context, tx pgx.Tx, r Rule, ticketID int64, a Action, routing bool) error {
	var err error
	switch a.Type {
	case "set_group":
		if routing { // a group implies its project
			_, err = tx.Exec(ctx, `UPDATE tickets t SET group_id = g.id, project_id = g.project_id, updated_at = now()
				FROM ticket_groups g WHERE t.id=$1 AND g.id=$2::bigint`, ticketID, a.Value)
			if err == nil {
				err = recomputeSLA(ctx, tx, ticketID)
			}
		}
	case "set_group_by_name":
		// Shared groups: one rule, every project. Picks the group with this
		// name in the ticket's own project; does nothing where none exists.
		if routing {
			_, err = tx.Exec(ctx, `UPDATE tickets t SET group_id = g.id, updated_at = now()
				FROM ticket_groups g WHERE t.id=$1 AND g.project_id = t.project_id AND lower(g.name) = lower($2)`, ticketID, a.Value)
			if err == nil {
				err = recomputeSLA(ctx, tx, ticketID)
			}
		}
	case "set_project":
		if routing {
			_, err = tx.Exec(ctx, `UPDATE tickets SET project_id = p.id,
				group_id = CASE WHEN group_id IN (SELECT id FROM ticket_groups WHERE project_id = p.id) THEN group_id END, updated_at = now()
				FROM ticket_projects p WHERE tickets.id=$1 AND p.id=$2::bigint`, ticketID, a.Value)
			if err == nil {
				err = recomputeSLA(ctx, tx, ticketID)
			}
		}
	case "add_tag":
		_, err = tx.Exec(ctx, `INSERT INTO entity_tags (tag_id, entity_type, entity_id)
			SELECT $1::bigint, 'ticket', $2 WHERE EXISTS (SELECT 1 FROM tags WHERE id=$1::bigint) ON CONFLICT DO NOTHING`, a.Value, ticketID)
	case "set_priority":
		if _, err = tx.Exec(ctx, `UPDATE tickets SET priority=$2 WHERE id=$1`, ticketID, a.Value); err == nil {
			err = recomputeSLA(ctx, tx, ticketID)
		}
	case "set_status":
		var before string
		base, statusID, rerr := resolveStatus(ctx, tx, a.Value)
		if rerr != nil {
			return nil // a custom status deleted since the rule was saved: nothing to set
		}
		if err = tx.QueryRow(ctx, `SELECT status FROM tickets WHERE id=$1`, ticketID).Scan(&before); err == nil {
			if _, err = tx.Exec(ctx, `UPDATE tickets SET status=$2, status_id=$3, snoozed_until=NULL WHERE id=$1`, ticketID, base, statusID); err == nil {
				err = slaTransition(ctx, tx, ticketID, before, base, time.Now())
			}
		}
	case "mark_read":
		_, err = tx.Exec(ctx, `UPDATE tickets SET unread=false WHERE id=$1`, ticketID)
	case "set_field":
		err = ruleSetField(ctx, tx, ticketID, a.Value)
	case "notify":
		err = ruleNotify(ctx, tx, r, ticketID, a)
	case "add_note":
		err = ruleNote(ctx, tx, "Automation · "+r.Name, ticketID, a.Text)
	case "remove_tag":
		_, err = tx.Exec(ctx, `DELETE FROM entity_tags WHERE tag_id=$1::bigint AND entity_type='ticket' AND entity_id=$2`, a.Value, ticketID)
	case "unassign":
		_, err = tx.Exec(ctx, `UPDATE tickets SET assignee_id=NULL WHERE id=$1`, ticketID)
	case "email_requester":
		err = ruleEmail(ctx, tx, r, ticketID, a)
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
	if r.Trigger != "email" {
		return 0, badRequest("Only email rules can be run on existing tickets; scheduled rules act on matching tickets at the next check.")
	}
	r.Enabled = true // running a paused rule by hand is allowed
	where := ""
	if openOnly {
		where = "AND t.status NOT IN ('resolved','closed','spam')"
	}
	cands, err := s.ruleCandidates(ctx, where)
	if err != nil {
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
	rules, err := loadRules(r.Context(), h.Svc.DB, "")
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
	if in.Conditions == nil {
		in.Conditions = []Condition{}
	}
	if in.Events == nil {
		in.Events = []Event{}
	}
	cond, _ := json.Marshal(in.Conditions)
	act, _ := json.Marshal(in.Actions)
	evs, _ := json.Marshal(in.Events)
	var row pgx.Row
	status := http.StatusCreated
	if r.PathValue("id") == "" {
		row = h.Svc.DB.QueryRow(r.Context(), `INSERT INTO automation_rules (name, enabled, position, mailbox_id, conditions, actions, stop, match_any, trigger, events, performer)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING `+ruleCols, in.Name, in.Enabled, in.Position, in.MailboxID, cond, act, in.Stop, in.MatchAny, in.Trigger, evs, in.Performer)
	} else {
		id, err := pathID(r, "id")
		if err != nil {
			fail(w, r, err)
			return
		}
		status = http.StatusOK
		// The trigger is fixed once a rule exists: its conditions only make sense for it.
		row = h.Svc.DB.QueryRow(r.Context(), `UPDATE automation_rules SET name=$2, enabled=$3, position=$4, mailbox_id=$5,
			conditions=$6, actions=$7, stop=$8, match_any=$9, events=$10, performer=$11 WHERE id=$1 AND trigger=$12 RETURNING `+ruleCols,
			id, in.Name, in.Enabled, in.Position, in.MailboxID, cond, act, in.Stop, in.MatchAny, evs, in.Performer, in.Trigger)
	}
	rule, err := scanRule(row)
	if err != nil {
		fail(w, r, err)
		return
	}
	_ = activity.Record(r.Context(), h.Svc.DB, "automation_rule", rule.ID, map[bool]string{true: "created", false: "updated"}[status == http.StatusCreated],
		map[string]any{"name": rule.Name, "trigger": rule.Trigger, "enabled": rule.Enabled})
	httpx.JSON(w, status, rule)
}

func (h *Handler) deleteRule(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var name string
	if err := h.Svc.DB.QueryRow(r.Context(), `DELETE FROM automation_rules WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
		fail(w, r, err)
		return
	}
	_ = activity.Record(r.Context(), h.Svc.DB, "automation_rule", id, "deleted", map[string]any{"name": name})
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

func (h *Handler) previewRule(w http.ResponseWriter, r *http.Request) {
	var in Rule
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	if in.Name == "" {
		in.Name = "preview"
	}
	if len(in.Actions) == 0 {
		in.Actions = []Action{{Type: "mark_read"}}
	}
	if in.Trigger == "update" && len(in.Events) == 0 {
		in.Events = []Event{{Type: "status"}} // the preview judges conditions only
	}
	if err := in.validate(); err != nil {
		fail(w, r, err)
		return
	}
	var n, already int
	var sample []TicketRef
	var err error
	if in.Trigger == "email" {
		n, sample, err = h.Svc.PreviewRule(r.Context(), in)
	} else {
		n, sample, err = h.Svc.PreviewTicketRule(r.Context(), in)
		if err == nil && in.Trigger == "time" && in.ID > 0 {
			already, err = h.Svc.alreadyActed(r.Context(), in.ID)
		}
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"matched": n, "sample": sample, "already": already})
}
