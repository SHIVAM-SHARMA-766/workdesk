package helpdesk

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
)

// Due dates: a date someone promises a ticket by ("fix by Friday"), apart
// from the SLA targets. It shows in lists and on the ticket, counts as
// overdue once passed (dueLateSQL), sorts with the SLA due times, and tells
// the ticket's agent once when it passes.

// setDue applies a patch's due_at (a time, or null to clear) and notes it.
func setDue(ctx context.Context, tx pgx.Tx, id int64, raw json.RawMessage, changes map[string]any) error {
	var due *time.Time
	if string(raw) != "null" {
		var t time.Time
		if err := json.Unmarshal(raw, &t); err != nil {
			return fmt.Errorf("%w: due_at must be a date and time", ErrInvalidPatch)
		}
		if t.Year() < 2000 || t.Year() > 2100 {
			return fmt.Errorf("%w: due date out of range", ErrInvalidPatch)
		}
		t = t.UTC().Truncate(time.Minute)
		due = &t
	}
	// A new date is a new promise: its reminder goes out again.
	tag, err := tx.Exec(ctx, `UPDATE tickets SET due_at = $2, due_alerted = false, updated_at = now()
		WHERE id = $1 AND due_at IS DISTINCT FROM $2`, id, due)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	if due == nil {
		changes["due"] = ""
	} else {
		changes["due"] = due.Format(time.RFC3339)
	}
	return nil
}

// DueAlerts tells each agent once when a ticket of theirs passes its due
// date. Returns how many notifications went out.
func (s *Service) DueAlerts(ctx context.Context) (int, error) {
	sent := 0
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE tickets SET due_alerted = true
			WHERE due_at <= $1 AND NOT due_alerted AND status IN ('new','open','pending') AND deleted_at IS NULL AND merged_into_id IS NULL
			RETURNING id, subject, assignee_id`, s.now())
		if err != nil {
			return err
		}
		type due struct {
			id       int64
			subject  string
			assignee *int64
		}
		hits, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (due, error) {
			var d due
			err := r.Scan(&d.id, &d.subject, &d.assignee)
			return d, err
		})
		if err != nil {
			return err
		}
		for _, d := range hits {
			if d.assignee == nil {
				continue // nobody owns it: it shows in Overdue for everyone
			}
			subject := d.subject
			if subject == "" {
				subject = "(no subject)"
			}
			if err := notify.Send(ctx, tx, *d.assignee, 0, "ticket_due", fmt.Sprintf("#%d %s", d.id, subject),
				"The due date set on this ticket has passed.", fmt.Sprintf("/tickets/%d", d.id)); err != nil {
				return err
			}
			sent++
		}
		return nil
	})
	return sent, err
}
