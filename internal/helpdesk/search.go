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
	// The snippet comes from the best matching message, so the result
	// shows why it matched rather than only the subject.
	rows, err := s.DB.Query(ctx, `SELECT t.id, t.subject, coalesce(nullif(t.requester_name, ''), t.requester_email),
		ts_rank(t.search, to_tsquery('simple', $1)) + coalesce(m.rank * 0.5, 0) - CASE WHEN t.automated THEN 0.2 ELSE 0 END,
		coalesce((SELECT cs.name FROM ticket_statuses cs WHERE cs.id = t.status_id), ''), t.status, t.last_message_at,
		coalesce(m.body, '')
		FROM tickets t
		LEFT JOIN LATERAL (SELECT ts_rank(m.search, to_tsquery('simple', $1)) AS rank, left(m.text_body, 20000) AS body
			FROM messages m WHERE m.ticket_id = t.id AND m.search @@ to_tsquery('simple', $1)
			ORDER BY 1 DESC, m.id DESC LIMIT 1) m ON true
		WHERE t.status <> 'spam' AND t.deleted_at IS NULL AND ($3::bigint[] IS NULL OR t.project_id = ANY($3)) AND (t.search @@ to_tsquery('simple', $1) OR m.body IS NOT NULL)
		ORDER BY 4 DESC, t.last_message_at DESC LIMIT $2`, tq, limit, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		var body string
		err := r.Scan(&res.ID, &res.Title, &res.Meta, &res.Rank, &res.StatusName, &res.Status, &res.At, &body)
		res.Type = "ticket"
		res.Ref = fmt.Sprintf("#%d", res.ID)
		if res.Title == "" {
			res.Title = "(no subject)"
		}
		res.Snippet = search.Snippet(search.Quoteless(body), q, 160)
		res.Href = fmt.Sprintf("/tickets/%d", res.ID)
		return res, err
	})
}
