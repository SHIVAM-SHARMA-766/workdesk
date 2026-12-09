package helpdesk

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
)

// assign gives a ticket to someone (0 = nobody) inside UpdateTicket's
// transaction, checked against the ticket's project after any transfer, and
// tells the new assignee.
func (s *Service) assign(ctx context.Context, tx pgx.Tx, id, to int64, changes map[string]any) error {
	var cur, project *int64
	var subject string
	if err := tx.QueryRow(ctx, `SELECT assignee_id, project_id, subject FROM tickets WHERE id=$1`, id).Scan(&cur, &project, &subject); err != nil {
		return err
	}
	if to < 0 {
		return fmt.Errorf("%w: unknown person", ErrInvalidPatch)
	}
	if (to == 0 && cur == nil) || (cur != nil && *cur == to) {
		return nil // no change
	}
	var next *int64
	name := ""
	if to != 0 {
		n, err := auth.Assignee(ctx, tx, to, access.Tickets, project)
		if err != nil {
			return err
		}
		next, name = &to, n
	}
	if _, err := tx.Exec(ctx, `UPDATE tickets SET assignee_id=$2 WHERE id=$1`, id, next); err != nil {
		return err
	}
	changes["assignee"] = name // "" = unassigned
	if next == nil {
		return nil
	}
	if subject == "" {
		subject = "(no subject)"
	}
	return notify.Send(ctx, tx, to, access.User(ctx), "ticket_assigned",
		fmt.Sprintf("#%d %s", id, subject), "A ticket was assigned to you.", fmt.Sprintf("/tickets/%d", id))
}
