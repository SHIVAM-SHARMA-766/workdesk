package kb

import (
	"context"
	"fmt"
	"strings"
	"time"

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
	rows, err := s.DB.Query(ctx, `SELECT p.id, p.title, left(p.body, 20000), sp.name, sp.kind, p.updated_at,
		ts_rank(p.search, to_tsquery('simple', $1)) + CASE WHEN lower(p.title) LIKE lower($2) || '%' THEN 1 ELSE 0 END
		FROM pages p JOIN spaces sp ON sp.id = p.space_id
		WHERE p.search @@ to_tsquery('simple', $1) AND (p.owner_id IS NULL OR p.owner_id = $6)
		  AND p.space_id IN (SELECT s.id FROM spaces s WHERE `+spaceVisible("s", "$4", "$5")+`)
		ORDER BY 7 DESC, p.updated_at DESC LIMIT $3`, tq, q, limit, scope, journal, access.User(ctx))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		var kind string
		var at time.Time
		err := r.Scan(&res.ID, &res.Title, &res.Snippet, &res.Meta, &kind, &at, &res.Rank)
		res.Type = "page"
		res.At = &at
		if kind == "journal" {
			res.Meta = "Journal"
		}
		res.Href = fmt.Sprintf("/kb/%d", res.ID)
		res.Snippet = search.Snippet(res.Snippet, q, 160)
		return res, err
	})
}

// Article is a knowledge page offered in the reply box.
type Article struct {
	ID        int64     `json:"id"`
	Title     string    `json:"title"`
	Space     string    `json:"space"`
	Snippet   string    `json:"snippet"`
	UpdatedAt time.Time `json:"updated_at"`
	URL       string    `json:"url,omitempty"` // its public address, when it has one
}

// stopWords are left out of a ticket subject when suggesting articles.
var stopWords = map[string]bool{"the": true, "and": true, "for": true, "with": true, "your": true, "you": true, "our": true, "are": true,
	"was": true, "not": true, "can": true, "how": true, "what": true, "this": true, "that": true, "from": true, "have": true, "has": true,
	"fwd": true, "fw": true, "re": true, "please": true, "help": true, "issue": true, "problem": true, "about": true, "into": true}

// Articles lists pages from shared spaces (never the journal or clippings) for
// the reply box: matching q, or with suggest, sharing any word with it (a
// ticket subject); recently edited ones when q is empty.
func (s *Service) Articles(ctx context.Context, q string, suggest bool, limit int) ([]Article, error) {
	scope, _ := spaceScope(ctx)
	siteOn := s.site(ctx).On
	tq := search.PrefixQuery(q)
	if suggest {
		var words []string
		for _, w := range strings.Fields(strings.ToLower(tq)) {
			w = strings.TrimSuffix(w, ":*")
			if len([]rune(w)) >= 3 && !stopWords[w] && w != "&" {
				words = append(words, w+":*")
			}
		}
		if len(words) == 0 {
			return []Article{}, nil
		}
		tq = strings.Join(words, " | ")
	}
	where, rank := "true", "0::real"
	if tq != "" {
		where, rank = "p.search @@ to_tsquery('simple', $3)", "ts_rank(p.search, to_tsquery('simple', $3))"
	}
	rows, err := s.DB.Query(ctx, `SELECT p.id, p.title, sp.name, left(p.body, 20000), p.updated_at, pa.title
		FROM pages p JOIN spaces sp ON sp.id = p.space_id LEFT JOIN public_articles pa ON pa.page_id = p.id
		WHERE sp.kind = 'normal' AND p.owner_id IS NULL AND p.published_at IS NOT NULL AND ($1::bigint[] IS NULL OR sp.id = ANY($1)) AND ($3 = '' OR `+where+`)
		ORDER BY `+rank+` DESC, p.updated_at DESC LIMIT $2`, scope, limit, tq)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Article, error) {
		var a Article
		var public *string
		err := r.Scan(&a.ID, &a.Title, &a.Space, &a.Snippet, &a.UpdatedAt, &public)
		if public != nil && siteOn {
			a.URL = s.absolute(articlePath(a.ID, *public))
		}
		a.Snippet = search.Snippet(a.Snippet, q, 120)
		return a, err
	})
	if out == nil {
		out = []Article{}
	}
	return out, err
}
