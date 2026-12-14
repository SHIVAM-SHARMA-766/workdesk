package kb

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

type Space struct {
	ID          int64     `json:"id"`
	Key         string    `json:"key"`
	Name        string    `json:"name"`
	Color       string    `json:"color"`
	Kind        string    `json:"kind"`
	Position    int       `json:"position"`
	CreatedAt   time.Time `json:"created_at"`
	Pages       int       `json:"pages"`
	Description string    `json:"description"`
	Drafts      int       `json:"drafts"` // unpublished articles (knowledge categories only)
}

const spaceSelect = `SELECT s.id, s.key, s.name, s.color, s.kind, s.position, s.created_at,
	(SELECT count(*) FROM pages p WHERE p.space_id = s.id), s.description,
	(SELECT count(*) FROM pages p WHERE p.space_id = s.id AND s.kind = 'normal' AND p.published_at IS NULL AND p.owner_id IS NULL)
	FROM spaces s`

func scanSpace(row pgx.Row) (Space, error) {
	var sp Space
	err := row.Scan(&sp.ID, &sp.Key, &sp.Name, &sp.Color, &sp.Kind, &sp.Position, &sp.CreatedAt, &sp.Pages, &sp.Description, &sp.Drafts)
	return sp, err
}

func (s *Service) Spaces(ctx context.Context) ([]Space, error) {
	if err := s.ensureDefaults(ctx); err != nil {
		return nil, err
	}
	scope, journal := spaceScope(ctx)
	rows, err := s.DB.Query(ctx, spaceSelect+` WHERE `+spaceVisible("s", "$1", "$2")+` ORDER BY CASE s.kind WHEN 'normal' THEN 0 WHEN 'journal' THEN 1 ELSE 2 END, s.position, lower(s.name)`, scope, journal)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Space, error) { return scanSpace(r) })
}

// spaceAllowed reports whether the person may open (and write in) a space.
func (s *Service) spaceAllowed(ctx context.Context, spaceID int64) (bool, error) {
	scope, journal := spaceScope(ctx)
	var ok bool
	err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM spaces s WHERE s.id=$3 AND `+spaceVisible("s", "$1", "$2")+`)`, scope, journal, spaceID).Scan(&ok)
	return ok, err
}

func (s *Service) Space(ctx context.Context, id int64) (Space, error) {
	return scanSpace(s.DB.QueryRow(ctx, spaceSelect+` WHERE s.id=$1`, id))
}

// ensureDefaults creates the Notes, Journal and Inbox spaces on first use.
func (s *Service) ensureDefaults(ctx context.Context) error {
	_, err := s.DB.Exec(ctx, `INSERT INTO spaces (key, name, color, kind, position) VALUES
		('notes', 'General', '#6366f1', 'normal', 0),
		('journal', 'Journal', '#10b981', 'journal', 100),
		('inbox', 'Clipped', '#f59e0b', 'inbox', 200)
		ON CONFLICT DO NOTHING`)
	return err
}

func (s *Service) spaceOfKind(ctx context.Context, kind string) (int64, error) {
	if err := s.ensureDefaults(ctx); err != nil {
		return 0, err
	}
	var id int64
	err := s.DB.QueryRow(ctx, `SELECT id FROM spaces WHERE kind=$1`, kind).Scan(&id)
	return id, err
}

var spaceKeyRe = regexp.MustCompile(`^[a-z][a-z0-9-]{1,29}$`)

type SpaceInput struct {
	Key         string  `json:"key"`
	Name        string  `json:"name"`
	Color       string  `json:"color"`
	Description *string `json:"description"`
}

func cleanDescription(d *string) (string, error) {
	if d == nil {
		return "", nil
	}
	v := strings.Join(strings.Fields(*d), " ")
	if len([]rune(v)) > 300 {
		return "", invalid("description must be 300 characters or fewer")
	}
	return v, nil
}

func (s *Service) CreateSpace(ctx context.Context, in SpaceInput) (Space, error) {
	in.Name = strings.TrimSpace(in.Name)
	in.Key = strings.ToLower(strings.TrimSpace(in.Key))
	if in.Key == "" {
		in.Key = strings.Trim(regexp.MustCompile(`[^a-z0-9]+`).ReplaceAllString(strings.ToLower(in.Name), "-"), "-")
		if len(in.Key) > 30 {
			in.Key = in.Key[:30]
		}
	}
	if in.Name == "" || len([]rune(in.Name)) > 60 {
		return Space{}, invalid("category name must be 1–60 characters")
	}
	if !spaceKeyRe.MatchString(in.Key) {
		return Space{}, invalid("space key must be 2–30 lowercase letters, digits or dashes")
	}
	if in.Color == "" {
		in.Color = "#6366f1"
	}
	desc, err := cleanDescription(in.Description)
	if err != nil {
		return Space{}, err
	}
	var id int64
	err = s.DB.QueryRow(ctx, `INSERT INTO spaces (key, name, color, description, position)
		VALUES ($1,$2,$3,$4, coalesce((SELECT max(position) + 1 FROM spaces WHERE kind='normal'), 0)) RETURNING id`, in.Key, in.Name, in.Color, desc).Scan(&id)
	if err != nil {
		if strings.Contains(err.Error(), "spaces_key_key") {
			return Space{}, fmt.Errorf("%w: a category called %q exists", ErrConflict, in.Name)
		}
		if strings.Contains(err.Error(), "spaces_color_hex") {
			return Space{}, invalid("color must look like #1a2b3c")
		}
		return Space{}, err
	}
	_ = activity.Record(ctx, s.DB, "space", id, "created", map[string]any{"name": in.Name})
	return s.Space(ctx, id)
}

func (s *Service) UpdateSpace(ctx context.Context, id int64, in SpaceInput) (Space, error) {
	name := strings.TrimSpace(in.Name)
	if len([]rune(name)) > 60 {
		return Space{}, invalid("category name must be 60 characters or fewer")
	}
	desc, err := cleanDescription(in.Description)
	if err != nil {
		return Space{}, err
	}
	tag, err := s.DB.Exec(ctx, `UPDATE spaces SET name=coalesce(nullif($2,''), name), color=coalesce(nullif($3,''), color),
		description = CASE WHEN $5 THEN $4 ELSE description END WHERE id=$1`, id, name, in.Color, desc, in.Description != nil)
	if err != nil {
		return Space{}, err
	}
	if tag.RowsAffected() == 0 {
		return Space{}, pgx.ErrNoRows
	}
	sp, err := s.Space(ctx, id)
	if err == nil {
		_ = activity.Record(ctx, s.DB, "space", id, "updated", map[string]any{"name": sp.Name})
	}
	return sp, err
}

// DeleteSpace removes an empty normal space. Journal/Inbox are permanent.
func (s *Service) DeleteSpace(ctx context.Context, id int64) error {
	sp, err := s.Space(ctx, id)
	if err != nil {
		return err
	}
	if sp.Kind != "normal" {
		return fmt.Errorf("%w: the %s space cannot be deleted", ErrConflict, sp.Name)
	}
	if sp.Pages > 0 {
		return fmt.Errorf("%w: move or delete its %d article(s) first", ErrConflict, sp.Pages)
	}
	if _, err = s.DB.Exec(ctx, `DELETE FROM spaces WHERE id=$1`, id); err != nil {
		return err
	}
	_ = activity.Record(ctx, s.DB, "space", id, "deleted", map[string]any{"name": sp.Name})
	return nil
}
