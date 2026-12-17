package helpdesk

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
)

// How SLA clocks move. Two clocks per ticket:
//
//   - Response: starts when a customer message arrives with nothing pending
//     (resp_started_at), stops when we reply. The target is "first response"
//     until the ticket has had a reply, then "next response".
//   - Resolution: starts when the ticket is created (res_started_at) and
//     ends when it is resolved.
//
// Both pause while the ticket is resolved or closed, and while Waiting on
// them or Snoozed when the policy says so; paused working time is added back
// (resp/res_paused_min), so due times move by exactly the pause. Due times
// are always recomputed from these facts, never nudged, so changing the
// priority, project, group, type, policy or business hours re-times a
// ticket correctly.

var allDay = &Calendar{Name: "24x7", TimeZone: "UTC", AllDay: true}

// pausedFor: a custom status may pause the clocks or keep them running
// whatever its built-in status says; resolved and closed always pause.
func pausedFor(status, sla string, p *Policy) bool {
	if status != "resolved" && status != "closed" {
		switch sla {
		case "pause":
			return true
		case "run":
			return false
		}
	}
	switch status {
	case "resolved", "closed":
		return true
	case "pending", "snoozed":
		return p == nil || p.PauseOnWaiting
	}
	return false
}

type slaFacts struct {
	status, priority, typ       string
	statusSLA                   string // the custom status's SLA rule, "base" without one
	project, group              *int64
	automated                   bool
	createdAt, mailboxSince     time.Time
	respStarted, firstResponded *time.Time
	resStarted, pausedAt        *time.Time
	respPaused, resPaused       int
	respDue, resDue             *time.Time
	alerts                      map[string]any
}

func loadFacts(ctx context.Context, tx pgx.Tx, id int64) (slaFacts, error) {
	var f slaFacts
	var alerts []byte
	err := tx.QueryRow(ctx, `SELECT t.status, t.priority, coalesce(t.fields->>(SELECT id::text FROM ticket_fields WHERE system_key='type'), ''),
		t.project_id, t.group_id, t.automated, t.created_at, mb.created_at, t.resp_started_at, t.first_responded_at, t.res_started_at,
		t.sla_paused_at, t.resp_paused_min, t.res_paused_min, t.sla_due_at, t.resolution_due, t.sla_alerts,
		coalesce((SELECT cs.sla FROM ticket_statuses cs WHERE cs.id = t.status_id), 'base')
		FROM tickets t JOIN mailboxes mb ON mb.id = t.mailbox_id WHERE t.id=$1 FOR UPDATE OF t`, id).
		Scan(&f.status, &f.priority, &f.typ, &f.project, &f.group, &f.automated, &f.createdAt, &f.mailboxSince, &f.respStarted, &f.firstResponded,
			&f.resStarted, &f.pausedAt, &f.respPaused, &f.resPaused, &f.respDue, &f.resDue, &alerts, &f.statusSLA)
	if err == nil {
		_ = json.Unmarshal(alerts, &f.alerts)
		if f.alerts == nil {
			f.alerts = map[string]any{}
		}
	}
	return f, err
}

// pickPolicy returns the first active matching policy, else the default.
func pickPolicy(ctx context.Context, tx pgx.Tx, f slaFacts) (*Policy, *Calendar, error) {
	ps, err := listPolicies(ctx, tx)
	if err != nil {
		return nil, nil, err
	}
	var chosen *Policy
	for i := range ps {
		p := &ps[i]
		if !p.Active {
			continue
		}
		if p.IsDefault || p.matches(f.project, f.group, f.typ) {
			chosen = p
			break
		}
	}
	if chosen == nil {
		return nil, nil, nil
	}
	cal, err := loadCalendar(ctx, tx, chosen.CalendarID)
	if err != nil {
		return chosen, allDay, nil
	}
	return chosen, &cal, nil
}

func sameTime(a, b *time.Time) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Equal(*b)
}

// recomputeSLA works out a ticket's policy and due times from its facts.
func recomputeSLA(ctx context.Context, tx pgx.Tx, id int64) error {
	f, err := loadFacts(ctx, tx, id)
	if err != nil {
		return err
	}
	p, cal, err := pickPolicy(ctx, tx, f)
	if err != nil {
		return err
	}
	var respDue, resDue *time.Time
	var policyID *int64
	if p != nil {
		policyID = &p.ID
		t := p.target(f.priority)
		c := cal
		if !t.Business {
			c = allDay
		}
		live := !f.automated && f.status != "spam" && !pausedFor(f.status, f.statusSLA, p)
		backlog := func(at *time.Time) bool { return at != nil && at.Before(f.mailboxSince.Add(-24*time.Hour)) }
		if live && f.respStarted != nil && !backlog(f.respStarted) {
			mins := t.First
			if f.firstResponded != nil {
				mins = t.Next
			}
			if mins > 0 {
				d := c.Add(*f.respStarted, mins+f.respPaused)
				respDue = &d
			}
		}
		if live && f.resStarted != nil && t.Resolve > 0 {
			d := c.Add(*f.resStarted, t.Resolve+f.resPaused)
			resDue = &d
		}
	}
	// Reminders and escalations belong to a due time: a new one starts afresh.
	if !sameTime(respDue, f.respDue) {
		for _, k := range []string{"resp_remind", "resp_esc"} {
			delete(f.alerts, k)
		}
	}
	if !sameTime(resDue, f.resDue) {
		for _, k := range []string{"res_remind", "res_esc"} {
			delete(f.alerts, k)
		}
	}
	alerts, _ := json.Marshal(f.alerts)
	_, err = tx.Exec(ctx, `UPDATE tickets SET sla_policy_id=$2, sla_due_at=$3, resolution_due=$4, sla_alerts=$5 WHERE id=$1`,
		id, policyID, respDue, resDue, alerts)
	return err
}

// slaTransition handles a status change: pausing, resuming (adding the
// paused working time back) and noting a late resolution. Whether the
// clocks were paused is the stored fact (sla_paused_at) and whether they
// should be comes from the ticket as it is now, so a move between custom
// statuses of the same built-in status pauses or resumes correctly too.
func slaTransition(ctx context.Context, tx pgx.Tx, id int64, from, to string, now time.Time) error {
	f, err := loadFacts(ctx, tx, id)
	if err != nil {
		return err
	}
	p, cal, err := pickPolicy(ctx, tx, f)
	if err != nil {
		return err
	}
	wasPaused, nowPaused := f.pausedAt != nil, pausedFor(f.status, f.statusSLA, p)
	if from != to && (to == "resolved" || to == "closed") && f.resDue != nil && now.After(*f.resDue) {
		if _, err := tx.Exec(ctx, `UPDATE tickets SET resolution_breached=true WHERE id=$1`, id); err != nil {
			return err
		}
	}
	switch {
	case !wasPaused && nowPaused:
		if _, err := tx.Exec(ctx, `UPDATE tickets SET sla_paused_at=$2 WHERE id=$1`, id, now); err != nil {
			return err
		}
	case wasPaused && !nowPaused && f.pausedAt != nil:
		c := allDay
		if p != nil && p.target(f.priority).Business && cal != nil {
			c = cal
		}
		mins := c.Between(*f.pausedAt, now)
		if _, err := tx.Exec(ctx, `UPDATE tickets SET sla_paused_at=NULL, res_paused_min = res_paused_min + $2,
			resp_paused_min = CASE WHEN resp_started_at IS NOT NULL THEN resp_paused_min + $2 ELSE resp_paused_min END WHERE id=$1`, id, mins); err != nil {
			return err
		}
	}
	return recomputeSLA(ctx, tx, id)
}

// slaInbound starts the clocks for a customer message: the resolution clock
// on a new ticket, the response clock when no response is pending.
func slaInbound(ctx context.Context, tx pgx.Tx, id int64, at time.Time, created bool) error {
	_, err := tx.Exec(ctx, `UPDATE tickets SET
		res_started_at = CASE WHEN $3 AND res_started_at IS NULL AND NOT automated THEN $2 ELSE res_started_at END,
		resp_started_at = CASE WHEN automated THEN resp_started_at WHEN resp_started_at IS NULL THEN $2 ELSE resp_started_at END,
		resp_paused_min = CASE WHEN resp_started_at IS NULL THEN 0 ELSE resp_paused_min END
		WHERE id=$1`, id, at, created)
	if err != nil {
		return err
	}
	return recomputeSLA(ctx, tx, id)
}

// slaOutbound stops the response clock for a reply (from workdesk or Gmail)
// and notes whether it came late.
func slaOutbound(ctx context.Context, tx pgx.Tx, id int64, at time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE tickets SET
		response_breached = response_breached OR (resp_started_at IS NOT NULL AND sla_due_at IS NOT NULL AND $2 > sla_due_at),
		first_responded_at = CASE WHEN resp_started_at IS NOT NULL OR first_responded_at IS NULL THEN coalesce(first_responded_at, $2) ELSE first_responded_at END,
		resp_started_at = NULL, resp_paused_min = 0
		WHERE id=$1`, id, at)
	if err != nil {
		return err
	}
	return recomputeSLA(ctx, tx, id)
}

// slaNewOutboundTicket starts the resolution clock on a ticket we opened by
// writing first; it begins paused (Waiting on them).
func slaNewOutboundTicket(ctx context.Context, tx pgx.Tx, id int64, at time.Time) error {
	if _, err := tx.Exec(ctx, `UPDATE tickets SET res_started_at=$2, first_responded_at=$2, sla_paused_at=$2 WHERE id=$1`, id, at); err != nil {
		return err
	}
	return recomputeSLA(ctx, tx, id)
}

// RecomputeOpenSLA re-times every ticket still in play (after a policy or
// calendar changes).
func (s *Service) RecomputeOpenSLA(ctx context.Context) error {
	rows, err := s.DB.Query(ctx, `SELECT id FROM tickets WHERE status IN ('new','open','pending','snoozed') AND deleted_at IS NULL`)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error { return recomputeSLA(ctx, tx, id) }); err != nil {
			slog.Warn("sla recompute failed", "ticket", id, "err", err)
		}
	}
	return nil
}
