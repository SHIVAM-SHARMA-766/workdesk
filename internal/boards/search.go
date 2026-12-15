package boards

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
)

func (s *Service) Search(ctx context.Context, q string, limit int) ([]search.Result, error) {
	tq := search.PrefixQuery(q)
	if tq == "" {
		return nil, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT i.id, i.title, left(i.description, 20000), p.key || '-' || i.number, p.name,
		c.name, c.category = 'done', i.updated_at,
		ts_rank(i.search, to_tsquery('simple', $1)) + CASE WHEN upper(p.key || '-' || i.number) = upper($2) THEN 5 ELSE 0 END
		  - CASE WHEN i.completed_at IS NOT NULL THEN 0.05 ELSE 0 END
		FROM issues i JOIN projects p ON p.id = i.project_id JOIN board_columns c ON c.id = i.column_id
		WHERE NOT p.archived AND ($4::bigint[] IS NULL OR i.project_id = ANY($4)) AND (i.search @@ to_tsquery('simple', $1) OR upper(p.key || '-' || i.number) = upper($2))
		ORDER BY 9 DESC, i.updated_at DESC LIMIT $3`, tq, q, limit, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		var at time.Time
		err := r.Scan(&res.ID, &res.Title, &res.Snippet, &res.Ref, &res.Meta, &res.StatusName, &res.Done, &at, &res.Rank)
		res.Type = "issue"
		res.At = &at
		res.Href = TaskHref(res.Ref)
		res.Snippet = search.Snippet(res.Snippet, q, 160)
		return res, err
	})
}
