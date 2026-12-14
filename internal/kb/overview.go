package kb

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// ArticleRef is a knowledge article in a list (no body).
type ArticleRef struct {
	ID        int64     `json:"id"`
	Title     string    `json:"title"`
	SpaceID   int64     `json:"space_id"`
	UpdatedAt time.Time `json:"updated_at"`
	Draft     bool      `json:"draft"`
}

// Category is a knowledge space with its first published articles.
type Category struct {
	Space
	Published int          `json:"published"`
	Articles  []ArticleRef `json:"articles"`
}

// Overview is the knowledge base front page: categories, drafts waiting to be
// published, and recently updated articles. Journal and clipped pages are left out.
type Overview struct {
	Categories []Category   `json:"categories"`
	Drafts     []ArticleRef `json:"drafts"`
	Recent     []ArticleRef `json:"recent"`
}

const perCategory = 5

func (s *Service) Overview(ctx context.Context) (*Overview, error) {
	spaces, err := s.Spaces(ctx)
	if err != nil {
		return nil, err
	}
	out := &Overview{Categories: []Category{}, Drafts: []ArticleRef{}, Recent: []ArticleRef{}}
	idx := map[int64]int{}
	var ids []int64
	for _, sp := range spaces {
		if sp.Kind != "normal" {
			continue
		}
		idx[sp.ID] = len(out.Categories)
		ids = append(ids, sp.ID)
		out.Categories = append(out.Categories, Category{Space: sp, Published: sp.Pages - sp.Drafts, Articles: []ArticleRef{}})
	}
	if len(ids) == 0 {
		return out, nil
	}
	scan := func(r pgx.CollectableRow) (ArticleRef, error) {
		var a ArticleRef
		err := r.Scan(&a.ID, &a.Title, &a.SpaceID, &a.UpdatedAt, &a.Draft)
		return a, err
	}
	// Per category: published articles in tree order, top level first.
	rows, err := s.DB.Query(ctx, `SELECT id, title, space_id, updated_at, false FROM (
		SELECT p.id, p.title, p.space_id, p.updated_at, row_number() OVER (PARTITION BY p.space_id ORDER BY p.parent_id IS NOT NULL, p.position, lower(p.title)) AS n
		FROM pages p WHERE p.space_id = ANY($1) AND p.owner_id IS NULL AND p.published_at IS NOT NULL) x
		WHERE n <= $2 ORDER BY space_id, n`, ids, perCategory)
	if err != nil {
		return nil, err
	}
	top, err := pgx.CollectRows(rows, scan)
	if err != nil {
		return nil, err
	}
	for _, a := range top {
		c := &out.Categories[idx[a.SpaceID]]
		c.Articles = append(c.Articles, a)
	}
	list := func(q string, args ...any) ([]ArticleRef, error) {
		rows, err := s.DB.Query(ctx, q, args...)
		if err != nil {
			return nil, err
		}
		items, err := pgx.CollectRows(rows, scan)
		if items == nil {
			items = []ArticleRef{}
		}
		return items, err
	}
	if out.Drafts, err = list(`SELECT id, title, space_id, updated_at, true FROM pages
		WHERE space_id = ANY($1) AND owner_id IS NULL AND published_at IS NULL ORDER BY updated_at DESC LIMIT 20`, ids); err != nil {
		return nil, err
	}
	if out.Recent, err = list(`SELECT id, title, space_id, updated_at, false FROM pages
		WHERE space_id = ANY($1) AND owner_id IS NULL AND published_at IS NOT NULL ORDER BY updated_at DESC LIMIT 8`, ids); err != nil {
		return nil, err
	}
	return out, nil
}
