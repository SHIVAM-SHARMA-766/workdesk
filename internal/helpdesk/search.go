package helpdesk

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
)

func (s *Service) Search(ctx context.Context, q string, limit int) ([]search.Result, error) {
	tq := search.PrefixQuery(q)
	if tq == "" {
		return nil, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT t.id, t.subject, coalesce(nullif(t.requester_name, ''), t.requester_email),
		ts_rank(t.search, to_tsquery('simple', $1))
		  + coalesce((SELECT max(ts_rank(m.search, to_tsquery('simple', $1))) * 0.5 FROM messages m WHERE m.ticket_id = t.id), 0)
		  - CASE WHEN t.automated THEN 0.2 ELSE 0 END,
		  coalesce((SELECT cs.name FROM ticket_statuses cs WHERE cs.id = t.status_id), ''), t.status, t.last_message_at
		FROM tickets t
		WHERE t.status <> 'spam' AND ($3::bigint[] IS NULL OR t.project_id = ANY($3)) AND (t.search @@ to_tsquery('simple', $1)
		   OR EXISTS (SELECT 1 FROM messages m WHERE m.ticket_id = t.id AND m.search @@ to_tsquery('simple', $1)))
		ORDER BY 4 DESC, t.last_message_at DESC LIMIT $2`, tq, limit, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		var custom string
		err := r.Scan(&res.ID, &res.Title, &res.Snippet, &res.Rank, &custom, &res.Status, &res.At)
		res.StatusName = custom
		res.Type = "ticket"
		if res.Title == "" {
			res.Title = "(no subject)"
		}
		res.Href = fmt.Sprintf("/tickets/%d", res.ID)
		return res, err
	})
}
