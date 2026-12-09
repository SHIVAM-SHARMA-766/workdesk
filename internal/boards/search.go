package boards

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
	rows, err := s.DB.Query(ctx, `SELECT i.id, p.key || '-' || i.number || ' ' || i.title, left(regexp_replace(i.description, '\s+', ' ', 'g'), 140),
		i.project_id,
		ts_rank(i.search, to_tsquery('simple', $1)) + CASE WHEN upper(p.key || '-' || i.number) = upper($2) THEN 5 ELSE 0 END
		  - CASE WHEN i.completed_at IS NOT NULL THEN 0.05 ELSE 0 END
		FROM issues i JOIN projects p ON p.id = i.project_id
		WHERE NOT p.archived AND ($4::bigint[] IS NULL OR i.project_id = ANY($4)) AND (i.search @@ to_tsquery('simple', $1) OR upper(p.key || '-' || i.number) = upper($2))
		ORDER BY 5 DESC LIMIT $3`, tq, q, limit, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		var project int64
		err := r.Scan(&res.ID, &res.Title, &res.Snippet, &project, &res.Rank)
		res.Type = "issue"
		res.Href = fmt.Sprintf("/boards/%d?issue=%d", project, res.ID)
		return res, err
	})
}
