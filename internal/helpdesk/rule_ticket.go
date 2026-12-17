package helpdesk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Update and time rules judge the ticket itself (not one email): its
// properties, and for time rules how long things have been as they are.

var (
	ticketCondFields = map[string]bool{"status": true, "priority": true, "project": true, "group": true, "assignee": true,
		"team": true, "tag": true, "field": true, "requester": true, "subject": true}
	timeCondFields = map[string]bool{"created_hours": true, "status_hours": true, "customer_reply_hours": true, "agent_reply_hours": true,
		"response_overdue_hours": true, "resolution_overdue_hours": true, "resolution_due_hours": true}
)

// maxTimeActions caps how many tickets one scheduled pass acts on; the
// rest wait for the next pass, so a broad new rule cannot stall the runner.
const maxTimeActions = 300

func checkTicketCond(c Condition, allowTime bool) error {
	bad := badRequest(fmt.Sprintf("Invalid condition: %s %s %q.", c.Field, c.Op, c.Value))
	v := strings.TrimSpace(c.Value)
	switch {
	case c.Field == "subject" || c.Field == "requester":
		if !condOps[c.Op] || v == "" {
			return bad
		}
	case timeCondFields[c.Field]:
		if !allowTime {
			return badRequest("Time conditions are only for scheduled rules.")
		}
		h, err := strconv.ParseFloat(v, 64)
		if (c.Op != "gt" && c.Op != "lt") || err != nil || h <= 0 || h > 8760 {
			return badRequest("A time condition needs more than / less than and 0.5–8760 hours.")
		}
	case ticketCondFields[c.Field]:
		if (c.Op != "is" && c.Op != "is_not") || v == "" {
			return bad
		}
		for _, x := range strings.Split(v, ",") {
			x = strings.TrimSpace(x)
			switch c.Field {
			case "status":
				if !validStatusKey(x) {
					return bad
				}
			case "priority":
				if !validPriority[x] {
					return bad
				}
			case "field":
				k, val, ok := strings.Cut(x, "=")
				if _, err := strconv.ParseInt(k, 10, 64); err != nil || !ok || val == "" {
					return badRequest("Pick a field and a value.")
				}
			default:
				if n, err := strconv.ParseInt(x, 10, 64); err != nil || n < 0 {
					return bad
				}
			}
		}
	default:
		return bad
	}
	return nil
}

// textOp is the shared text matcher (email and ticket conditions).
// addr: the haystack is "name <email>", so equals/ends_with look at the address.
func textOp(op, hay, value string, addr bool) bool {
	v := strings.ToLower(strings.TrimSpace(value))
	switch op {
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
		return hay == v || (addr && strings.HasSuffix(hay, "<"+v+">"))
	case "starts_with":
		return strings.HasPrefix(hay, v)
	case "ends_with":
		if addr {
			hay = strings.TrimSuffix(hay, ">")
		}
		return strings.HasSuffix(hay, v)
	}
	return false
}

type ticketFacts struct {
	id, mailbox                            int64
	status, priority, subject, requester   string
	project, group, assignee               *int64
	fields                                 map[string]any
	tags, teams                            []int64
	created, statusChanged                 time.Time
	lastIn, lastOut, slaDue, resolutionDue *time.Time
}

var factsSelect = `SELECT t.id, t.mailbox_id, coalesce('s' || t.status_id, t.status), t.priority, lower(t.subject), lower(t.requester_name || ' <' || t.requester_email || '>'),
	t.project_id, t.group_id, t.assignee_id, t.fields, t.created_at, t.status_changed_at, t.last_inbound_at, t.last_outbound_at, t.sla_due_at, t.resolution_due,
	coalesce((SELECT array_agg(e.tag_id) FROM entity_tags e WHERE e.entity_type='ticket' AND e.entity_id=t.id), '{}'),
	coalesce((SELECT array_agg(tm.id) FROM teams tm WHERE ` + covers("tm.id") + `), '{}')
	FROM tickets t `

func loadTicketFacts(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, where string, args ...any) ([]ticketFacts, error) {
	rows, err := q.Query(ctx, factsSelect+where, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (ticketFacts, error) {
		var f ticketFacts
		var raw []byte
		err := r.Scan(&f.id, &f.mailbox, &f.status, &f.priority, &f.subject, &f.requester, &f.project, &f.group, &f.assignee, &raw,
			&f.created, &f.statusChanged, &f.lastIn, &f.lastOut, &f.slaDue, &f.resolutionDue, &f.tags, &f.teams)
		f.fields = map[string]any{}
		_ = json.Unmarshal(raw, &f.fields)
		return f, err
	})
}

func idStr(p *int64) string {
	if p == nil {
		return "0"
	}
	return strconv.FormatInt(*p, 10)
}

func inList(list, v string) bool {
	for _, x := range strings.Split(list, ",") {
		if strings.TrimSpace(x) == v {
			return true
		}
	}
	return false
}

func anyInList(list string, ids []int64) bool {
	for _, id := range ids {
		if inList(list, strconv.FormatInt(id, 10)) {
			return true
		}
	}
	return false
}

func fieldHas(f *ticketFacts, list string) bool {
	for _, spec := range strings.Split(list, ",") {
		k, want, _ := strings.Cut(strings.TrimSpace(spec), "=")
		switch v := f.fields[k].(type) {
		case string:
			if v == want {
				return true
			}
		case bool:
			if v == (want == "yes") {
				return true
			}
		case float64:
			if strconv.FormatFloat(v, 'f', -1, 64) == want {
				return true
			}
		case []any:
			for _, x := range v {
				if s, ok := x.(string); ok && s == want {
					return true
				}
			}
		case nil:
			if want == "no" { // an unset checkbox is "No"
				return true
			}
		}
	}
	return false
}

// hoursOf gives the measure a time condition compares, or ok=false when it
// does not apply (never replied, no due time, not overdue yet…).
func hoursOf(field string, f *ticketFacts, now time.Time) (float64, bool) {
	since := func(t *time.Time) (float64, bool) {
		if t == nil {
			return 0, false
		}
		return now.Sub(*t).Hours(), true
	}
	switch field {
	case "created_hours":
		return since(&f.created)
	case "status_hours":
		return since(&f.statusChanged)
	case "customer_reply_hours":
		return since(f.lastIn)
	case "agent_reply_hours":
		return since(f.lastOut)
	case "response_overdue_hours", "resolution_overdue_hours":
		due := f.slaDue
		if field == "resolution_overdue_hours" {
			due = f.resolutionDue
		}
		h, ok := since(due)
		return h, ok && h >= 0
	case "resolution_due_hours":
		if f.resolutionDue == nil {
			return 0, false
		}
		h := f.resolutionDue.Sub(now).Hours()
		return h, h >= 0
	}
	return 0, false
}

func (c Condition) matchTicket(f *ticketFacts, now time.Time) bool {
	is := func(hit bool) bool { return hit == (c.Op == "is") }
	switch c.Field {
	case "subject":
		return textOp(c.Op, f.subject, c.Value, false)
	case "requester":
		return textOp(c.Op, f.requester, c.Value, true)
	case "status":
		return is(inList(c.Value, f.status))
	case "priority":
		return is(inList(c.Value, f.priority))
	case "project":
		return is(inList(c.Value, idStr(f.project)))
	case "group":
		return is(inList(c.Value, idStr(f.group)))
	case "assignee":
		return is(inList(c.Value, idStr(f.assignee)))
	case "team":
		return is(anyInList(c.Value, f.teams))
	case "tag":
		return is(anyInList(c.Value, f.tags))
	case "field":
		return is(fieldHas(f, c.Value))
	}
	if timeCondFields[c.Field] {
		h, ok := hoursOf(c.Field, f, now)
		if !ok {
			return false
		}
		want, _ := strconv.ParseFloat(strings.TrimSpace(c.Value), 64)
		if c.Op == "gt" {
			return h > want
		}
		return h < want
	}
	return false
}

func (r *Rule) matchesTicket(f *ticketFacts, now time.Time) bool {
	if !r.Enabled || (r.MailboxID != nil && *r.MailboxID != f.mailbox) {
		return false
	}
	for _, c := range r.Conditions {
		if c.matchTicket(f, now) == r.MatchAny {
			return r.MatchAny
		}
	}
	return !r.MatchAny || len(r.Conditions) == 0
}

// --- Events ---

type ticketState struct {
	status, priority         string
	project, group, assignee *int64
	tags                     []int64
}

func snapshot(ctx context.Context, tx pgx.Tx, id int64) (ticketState, error) {
	var s ticketState
	err := tx.QueryRow(ctx, `SELECT coalesce('s' || status_id, status), priority, project_id, group_id, assignee_id,
		coalesce((SELECT array_agg(tag_id) FROM entity_tags WHERE entity_type='ticket' AND entity_id=$1), '{}') FROM tickets WHERE id=$1`, id).
		Scan(&s.status, &s.priority, &s.project, &s.group, &s.assignee, &s.tags)
	return s, err
}

// events lists what changed from a to b.
func (a ticketState) events(b ticketState) []Event {
	var out []Event
	add := func(typ, from, to string) {
		if from != to {
			out = append(out, Event{Type: typ, From: from, To: to})
		}
	}
	add("status", a.status, b.status)
	add("priority", a.priority, b.priority)
	add("project", idStr(a.project), idStr(b.project))
	add("group", idStr(a.group), idStr(b.group))
	add("assignee", idStr(a.assignee), idStr(b.assignee))
	for _, t := range b.tags {
		if !slices.Contains(a.tags, t) {
			out = append(out, Event{Type: "tag_added", To: strconv.FormatInt(t, 10)})
		}
	}
	return out
}

func (e Event) matches(x Event) bool {
	return e.Type == x.Type && (e.From == "" || e.From == x.From) && (e.To == "" || e.To == x.To)
}

// performerOf: a person in the app, or the system (runner, time rules).
func performerOf(ctx context.Context) string {
	if access.User(ctx) != 0 {
		return "agent"
	}
	return "system"
}

// withEvents runs fn inside tx and then the update rules for whatever fn
// changed (plus extra events such as a note or a reply). Changes made by
// update rules themselves raise no further events, so rules cannot loop.
func withEvents(ctx context.Context, tx pgx.Tx, id int64, performer string, extra []Event, fn func() error) error {
	before, err := snapshot(ctx, tx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return fn() // no such ticket: fn decides (an error, or a quiet no-op)
	}
	if err != nil {
		return err
	}
	if err := fn(); err != nil {
		return err
	}
	after, err := snapshot(ctx, tx, id)
	if err != nil {
		return err
	}
	if err := runUpdateRules(ctx, tx, id, performer, append(before.events(after), extra...)); err != nil {
		return err
	}
	// Watchers hear the net result, rules' changes included.
	final, err := snapshot(ctx, tx, id)
	if err != nil {
		return err
	}
	return notifyWatchers(ctx, tx, id, append(before.events(final), extra...), "")
}

func runUpdateRules(ctx context.Context, tx pgx.Tx, id int64, performer string, evs []Event) error {
	if len(evs) == 0 {
		return nil
	}
	rules, err := loadRules(ctx, tx, "update")
	if err != nil || len(rules) == 0 {
		return err
	}
	var facts []ticketFacts
	for _, r := range rules {
		if !r.Enabled || (r.Performer != "any" && r.Performer != performer) {
			continue
		}
		hit := false
		for _, want := range r.Events {
			for _, got := range evs {
				hit = hit || want.matches(got)
			}
		}
		if !hit {
			continue
		}
		if facts == nil { // load lazily; reload after each rule that acts
			if facts, err = loadTicketFacts(ctx, tx, `WHERE t.id=$1`, id); err != nil || len(facts) == 0 {
				return err
			}
		}
		if !r.matchesTicket(&facts[0], time.Now()) {
			continue
		}
		if err := runRule(ctx, tx, r, id, true); err != nil {
			return err
		}
		facts = nil
		if r.Stop {
			break
		}
	}
	return nil
}

// --- Scheduled rules ---

// RunTimeRules checks every open ticket against the scheduled rules. A rule
// acts on a ticket once, and again only after its conditions stopped
// matching for a while (a pending ticket that was answered and went pending
// again, say). Returns how many times rules acted.
func (s *Service) RunTimeRules(ctx context.Context) (int, error) {
	all, err := loadRules(ctx, s.DB, "time")
	if err != nil {
		return 0, err
	}
	var rules []Rule
	var ids []int64
	for _, r := range all {
		if r.Enabled {
			rules, ids = append(rules, r), append(ids, r.ID)
		}
	}
	// Closed or spam tickets are out of scope: forget them, so a reopened
	// ticket is judged afresh.
	if _, err := s.DB.Exec(ctx, `DELETE FROM automation_runs a USING tickets t WHERE t.id = a.ticket_id AND t.status IN ('closed','spam')`); err != nil {
		return 0, err
	}
	if len(rules) == 0 {
		return 0, nil
	}
	facts, err := loadTicketFacts(ctx, s.DB, `WHERE t.status NOT IN ('closed','spam') AND t.deleted_at IS NULL ORDER BY t.id`)
	if err != nil {
		return 0, err
	}
	rows, err := s.DB.Query(ctx, `SELECT rule_id, ticket_id FROM automation_runs WHERE rule_id = ANY($1)`, ids)
	if err != nil {
		return 0, err
	}
	done := map[[2]int64]bool{}
	var a, b int64
	if _, err := pgx.ForEachRow(rows, []any{&a, &b}, func() error { done[[2]int64{a, b}] = true; return nil }); err != nil {
		return 0, err
	}
	now := s.now()
	var rearm [][2]int64
	acted := 0
	for i := range facts {
		f := &facts[i]
		for _, r := range rules {
			key := [2]int64{r.ID, f.id}
			if !r.matchesTicket(f, now) {
				if done[key] {
					rearm = append(rearm, key)
				}
				continue
			}
			if !done[key] {
				if acted >= maxTimeActions {
					break
				}
				err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
					ct, err := tx.Exec(ctx, `INSERT INTO automation_runs (rule_id, ticket_id, fired_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, r.ID, f.id, now)
					if err != nil || ct.RowsAffected() == 0 {
						return err
					}
					return withEvents(ctx, tx, f.id, "system", nil, func() error { return runRule(ctx, tx, r, f.id, true) })
				})
				if err != nil {
					slog.Warn("scheduled rule failed", "rule", r.Name, "ticket", f.id, "err", err)
					continue
				}
				acted++
			}
			if r.Stop {
				break
			}
		}
	}
	for _, k := range rearm {
		if _, err := s.DB.Exec(ctx, `DELETE FROM automation_runs WHERE rule_id=$1 AND ticket_id=$2`, k[0], k[1]); err != nil {
			return acted, err
		}
	}
	return acted, nil
}

// PreviewTicketRule counts open tickets that match an update or time rule's
// conditions now; for a saved time rule, also those it already acted on.
func (s *Service) PreviewTicketRule(ctx context.Context, r Rule) (int, []TicketRef, error) {
	r.Enabled = true
	facts, err := loadTicketFacts(ctx, s.DB, `WHERE t.status NOT IN ('closed','spam') AND t.deleted_at IS NULL ORDER BY t.last_message_at DESC`)
	if err != nil {
		return 0, nil, err
	}
	now := s.now()
	var ids []int64
	for i := range facts {
		if r.matchesTicket(&facts[i], now) {
			ids = append(ids, facts[i].id)
		}
	}
	sample := []TicketRef{}
	if len(ids) > 0 {
		lim := ids[:min(len(ids), 8)]
		rows, err := s.DB.Query(ctx, `SELECT id, subject, requester_email FROM tickets WHERE id = ANY($1) ORDER BY last_message_at DESC`, lim)
		if err != nil {
			return 0, nil, err
		}
		if sample, err = pgx.CollectRows(rows, pgx.RowToStructByPos[TicketRef]); err != nil {
			return 0, nil, err
		}
	}
	return len(ids), sample, nil
}

// alreadyActed: how many of these tickets a saved time rule already acted on.
func (s *Service) alreadyActed(ctx context.Context, ruleID int64) (int, error) {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT count(*) FROM automation_runs a JOIN tickets t ON t.id = a.ticket_id
		WHERE a.rule_id=$1 AND t.status NOT IN ('closed','spam') AND t.deleted_at IS NULL`, ruleID).Scan(&n)
	return n, err
}

// --- Actions that talk: notify, note, email ---

// ticketVals are the placeholder values for a ticket.
func ticketVals(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, ticketID int64) (map[string]string, error) {
	var subject, reqName, reqEmail, mbEmail, mbName, org string
	err := q.QueryRow(ctx, `SELECT t.subject, t.requester_name, t.requester_email, m.email, m.display_name,
		coalesce((SELECT value #>> '{}' FROM app_settings WHERE key='org_name'), '')
		FROM tickets t JOIN mailboxes m ON m.id = t.mailbox_id WHERE t.id=$1`, ticketID).Scan(&subject, &reqName, &reqEmail, &mbEmail, &mbName, &org)
	if err != nil {
		return nil, err
	}
	if org == "" {
		org = mbName
	}
	if mbName == "" {
		mbName = mbEmail
	}
	return map[string]string{
		"{{ticket.id}}": fmt.Sprint(ticketID), "{{ticket.subject}}": subject, "{{requester.name}}": reqName,
		"{{requester.first_name}}": firstName(reqName, reqEmail), "{{requester.email}}": reqEmail,
		"{{mailbox.name}}": mbName, "{{mailbox.email}}": mbEmail, "{{org.name}}": org,
	}, nil
}

// ruleNotify tells the assignee, the covering team and/or named people.
func ruleNotify(ctx context.Context, tx pgx.Tx, r Rule, ticketID int64, a Action) error {
	var assignee, project *int64
	var subject string
	if err := tx.QueryRow(ctx, `SELECT assignee_id, project_id, subject FROM tickets WHERE id=$1`, ticketID).Scan(&assignee, &project, &subject); err != nil {
		return err
	}
	var to []int64
	add := func(id int64) {
		if !slices.Contains(to, id) {
			to = append(to, id)
		}
	}
	for _, p := range strings.Split(a.Value, ",") {
		switch p = strings.TrimSpace(p); p {
		case "assignee":
			if assignee != nil {
				add(*assignee)
			}
		case "team":
			ids, err := coveringMembers(ctx, tx, ticketID)
			if err != nil {
				return err
			}
			for _, id := range ids {
				add(id)
			}
		default:
			if id, err := strconv.ParseInt(p, 10, 64); err == nil {
				add(id)
			}
		}
	}
	body := fmt.Sprintf("Automation rule “%s” flagged this ticket.", r.Name)
	if a.Text != "" {
		vals, err := ticketVals(ctx, tx, ticketID)
		if err != nil {
			return err
		}
		body = fillTemplate(a.Text, vals)
	}
	if subject == "" {
		subject = "(no subject)"
	}
	for _, uid := range to {
		if _, err := auth.CanSee(ctx, tx, uid, access.Tickets, project); err != nil {
			if errors.As(err, new(*httpx.Error)) {
				continue // left, deactivated, or cannot see this ticket
			}
			return err
		}
		if err := notify.Send(ctx, tx, uid, access.User(ctx), "automation", fmt.Sprintf("#%d %s", ticketID, subject), body, fmt.Sprintf("/tickets/%d", ticketID)); err != nil {
			return err
		}
	}
	return nil
}

// ruleNote adds a private note signed by the rule.
func ruleNote(ctx context.Context, tx pgx.Tx, by string, ticketID int64, text string) error {
	vals, err := ticketVals(ctx, tx, ticketID)
	if err != nil {
		return err
	}
	// Written by the rule, not by whoever set it off: no author.
	if _, err := tx.Exec(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, text_body, sent_at, from_name)
		SELECT id, mailbox_id, 'note', $2, now(), $3 FROM tickets WHERE id=$1`,
		ticketID, fillTemplate(text, vals), by); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE tickets SET updated_at=now() WHERE id=$1`, ticketID); err != nil {
		return err
	}
	return activity.Record(ctx, tx, "ticket", ticketID, "note_added", map[string]any{"by_rule": by})
}

// ruleEmail queues an email to the requester through the customer email
// queue (same mailbox and thread, same skips: spam, automated, bounced…).
// One pending email per rule and ticket.
func ruleEmail(ctx context.Context, tx pgx.Tx, r Rule, ticketID int64, a Action) error {
	_, err := tx.Exec(ctx, `INSERT INTO customer_notices (ticket_id, event, subject, body, rule_id)
		SELECT $1, 'rule', $2, $3, nullif($4::bigint, 0)
		WHERE NOT EXISTS (SELECT 1 FROM customer_notices WHERE ticket_id=$1 AND event='rule' AND rule_id=$4 AND state='pending')`,
		ticketID, a.Value, a.Text, r.ID)
	return err
}
