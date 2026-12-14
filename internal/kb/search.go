package kb

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
)

func (s *Service) Search(ctx context.Context, q string, limit int) ([]search.Result, error) {
	tq := search.PrefixQuery(q)
	if tq == "" {
		return nil, nil
	}
	scope, journal := spaceScope(ctx)
	rows, err := s.DB.Query(ctx, `SELECT 'page', id, title, left(body, 20000), '',
		ts_rank(search, to_tsquery('simple', $1)) + CASE WHEN lower(title) LIKE lower($2) || '%' THEN 1 ELSE 0 END
		FROM pages WHERE search @@ to_tsquery('simple', $1) AND (owner_id IS NULL OR owner_id = $6)
		  AND space_id IN (SELECT s.id FROM spaces s WHERE `+spaceVisible("s", "$4", "$5")+`)
		ORDER BY 6 DESC LIMIT $3`, tq, q, limit, scope, journal, access.User(ctx))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		err := r.Scan(&res.Type, &res.ID, &res.Title, &res.Snippet, &res.Href, &res.Rank)
		res.Href = fmt.Sprintf("/kb/%d", res.ID)
		res.Snippet = search.Snippet(res.Snippet, q, 140)
		return res, err
	})
}
