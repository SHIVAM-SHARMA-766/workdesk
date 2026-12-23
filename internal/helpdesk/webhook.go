package helpdesk

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

// WebhookTicket is the ticket object a webhook carries, read in the
// transaction that changed it; nil once the ticket is gone.
func WebhookTicket(ctx context.Context, q activity.DBTX, id int64) (any, error) {
	t, err := scanTicket(q.QueryRow(ctx, ticketSelect+` WHERE t.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return t, nil
}
