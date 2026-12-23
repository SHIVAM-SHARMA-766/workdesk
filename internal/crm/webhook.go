package crm

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

// WebhookContact and WebhookCompany are the objects a webhook carries,
// read in the transaction that changed them; nil once deleted.
func WebhookContact(ctx context.Context, q activity.DBTX, id int64) (any, error) {
	c, err := scanContact(q.QueryRow(ctx, contactSelect+` WHERE x.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return c, nil
}

func WebhookCompany(ctx context.Context, q activity.DBTX, id int64) (any, error) {
	c, err := scanCompany(q.QueryRow(ctx, companySelect+` WHERE c.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return c, nil
}
