package helpdesk

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
)

// humanMinutes says "45 min", "3 h", "2 d 4 h".
func humanMinutes(m int) string {
	switch {
	case m < 60:
		return fmt.Sprintf("%d min", m)
	case m < 1440:
		if m%60 == 0 {
			return fmt.Sprintf("%d h", m/60)
		}
		return fmt.Sprintf("%d h %d min", m/60, m%60)
	default:
		d, h := m/1440, (m%1440)/60
		if h == 0 {
			return fmt.Sprintf("%d d", d)
		}
		return fmt.Sprintf("%d d %d h", d, h)
	}
}

// SLAAlerts sends reminders before due times and escalations after them,
// and marks breaches. Each reminder and each escalation level goes out
// once per due time (sla_alerts is reset whenever a due time changes).
// Returns how many notifications were sent.
func (s *Service) SLAAlerts(ctx context.Context) (int, error) {
	now := s.now()
	rows, err := s.DB.Query(ctx, `SELECT t.id, t.subject, t.assignee_id, t.sla_due_at, t.resolution_due, t.first_responded_at IS NULL, t.sla_alerts, t.sla_policy_id
		FROM tickets t WHERE t.status IN ('new','open') AND t.deleted_at IS NULL AND t.sla_policy_id IS NOT NULL
		  AND (t.sla_due_at IS NOT NULL OR t.resolution_due IS NOT NULL)`)
	if err != nil {
		return 0, err
	}
	type row struct {
		id       int64
		subject  string
		assignee *int64
		respDue  *time.Time
		resDue   *time.Time
		first    bool
		alerts   []byte
		policy   int64
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (row, error) {
		var x row
		err := r.Scan(&x.id, &x.subject, &x.assignee, &x.respDue, &x.resDue, &x.first, &x.alerts, &x.policy)
		return x, err
	})
	if err != nil || len(items) == 0 {
		return 0, err
	}
	policies, err := s.Policies(ctx)
	if err != nil {
		return 0, err
	}
	byID := map[int64]*Policy{}
	for i := range policies {
		byID[policies[i].ID] = &policies[i]
	}
	sent := 0
	for _, it := range items {
		p := byID[it.policy]
		if p == nil {
			continue
		}
		alerts := map[string]any{}
		_ = json.Unmarshal(it.alerts, &alerts)
		subject := it.subject
		if subject == "" {
			subject = "(no subject)"
		}
		title := fmt.Sprintf("#%d %s", it.id, subject)
		href := fmt.Sprintf("/tickets/%d", it.id)
		changed := false
		var notes []func(tx pgx.Tx) error
		tell := func(users []int64, kind, body string) {
			for _, u := range users {
				u := u
				notes = append(notes, func(tx pgx.Tx) error { return notify.Send(ctx, tx, u, 0, kind, title, body, href) })
				sent++
			}
		}
		check := func(prefix, what string, due *time.Time, steps []Escalation) {
			if due == nil {
				return
			}
			left := int(due.Sub(now) / time.Minute)
			if p.RemindBefore > 0 && left > 0 && left <= p.RemindBefore && alerts[prefix+"_remind"] == nil {
				to := []int64{}
				if it.assignee != nil {
					to = append(to, *it.assignee)
				} else if len(steps) > 0 {
					to = steps[0].Users
				}
				tell(to, "sla_reminder", fmt.Sprintf("%s due in %s.", what, humanMinutes(left)))
				alerts[prefix+"_remind"] = now.Unix()
				changed = true
			}
			if !now.Before(*due) {
				over := int(now.Sub(*due) / time.Minute)
				done, _ := alerts[prefix+"_esc"].(float64)
				for i, st := range steps {
					if i < int(done) || over < st.After {
						continue
					}
					to := slices.Clone(st.Users)
					if i == 0 && it.assignee != nil && !slices.Contains(to, *it.assignee) {
						to = append(to, *it.assignee)
					}
					tell(to, "sla_breach", fmt.Sprintf("%s overdue by %s (escalation level %d).", what, humanMinutes(max(over, 1)), i+1))
					alerts[prefix+"_esc"] = float64(i + 1)
					changed = true
				}
			}
		}
		respWhat := "Next response"
		if it.first {
			respWhat = "First response"
		}
		check("resp", respWhat, it.respDue, p.Escalations.Response)
		check("res", "Resolution", it.resDue, p.Escalations.Resolution)
		respBreached := it.respDue != nil && !now.Before(*it.respDue)
		resBreached := it.resDue != nil && !now.Before(*it.resDue)
		if !changed && !respBreached && !resBreached {
			continue
		}
		aj, _ := json.Marshal(alerts)
		if err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `UPDATE tickets SET sla_alerts=$2, response_breached = response_breached OR $3,
				resolution_breached = resolution_breached OR $4 WHERE id=$1`, it.id, aj, respBreached, resBreached); err != nil {
				return err
			}
			for _, n := range notes {
				if err := n(tx); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return sent, err
		}
	}
	return sent, nil
}
