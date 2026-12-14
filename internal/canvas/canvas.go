// Package canvas stores Excalidraw drawings: multi-page scenes with version
// history, images (by Excalidraw file id) and PNG thumbnails.
package canvas

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
)

type Service struct {
	DB    *pgxpool.Pool
	Files *files.Store
	Now   func() time.Time
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

var (
	ErrInvalid  = errors.New("invalid")
	ErrConflict = errors.New("conflict")
)

func invalid(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

const (
	versionWindow = 10 * time.Minute
	maxScene      = 10 << 20
	maxImage      = 5 << 20
	maxThumb      = 1 << 20
)

type Drawing struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	Mode     string `json:"mode"`
	HasThumb bool   `json:"has_thumb"`
	// The first page: the drawing's picture. Empty means it has no shapes;
	// ThumbStale means the picture is missing or shows an older version.
	FirstPageID int64      `json:"first_page_id"`
	Empty       bool       `json:"empty"`
	ThumbStale  bool       `json:"thumb_stale"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	Pages       []PageMeta `json:"pages,omitempty"`
	PageCount   int        `json:"page_count"`
}

type PageMeta struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	Position  int       `json:"position"`
	Version   int       `json:"version"`
	UpdatedAt time.Time `json:"updated_at"`
}

const drawingSelect = `SELECT d.id, d.title, d.mode, d.thumb_sha256 IS NOT NULL, d.created_at, d.updated_at,
	(SELECT count(*) FROM drawing_pages p WHERE p.drawing_id = d.id),
	coalesce(fp.id, 0), coalesce(fp.element_count, 0) = 0,
	coalesce(fp.element_count, 0) > 0 AND (d.thumb_sha256 IS NULL OR d.thumb_page_id IS DISTINCT FROM fp.id OR d.thumb_version IS DISTINCT FROM fp.version)
	FROM drawings d LEFT JOIN LATERAL (SELECT p.id, p.version, p.element_count FROM drawing_pages p
		WHERE p.drawing_id = d.id ORDER BY p.position, p.id LIMIT 1) fp ON true`

func scanDrawing(row pgx.Row) (Drawing, error) {
	var d Drawing
	err := row.Scan(&d.ID, &d.Title, &d.Mode, &d.HasThumb, &d.CreatedAt, &d.UpdatedAt, &d.PageCount,
		&d.FirstPageID, &d.Empty, &d.ThumbStale)
	return d, err
}

func (s *Service) List(ctx context.Context, q string) ([]Drawing, error) {
	rows, err := s.DB.Query(ctx, drawingSelect+` WHERE $1 = '' OR d.title ILIKE '%' || $1 || '%'
		OR EXISTS (SELECT 1 FROM drawing_pages p WHERE p.drawing_id = d.id AND p.text ILIKE '%' || $1 || '%')
		ORDER BY d.updated_at DESC LIMIT 200`, strings.TrimSpace(q))
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Drawing, error) { return scanDrawing(r) })
	if out == nil {
		out = []Drawing{}
	}
	return out, err
}

func (s *Service) Get(ctx context.Context, id int64) (Drawing, error) {
	d, err := scanDrawing(s.DB.QueryRow(ctx, drawingSelect+` WHERE d.id=$1`, id))
	if err != nil {
		return d, err
	}
	rows, err := s.DB.Query(ctx, `SELECT id, name, position, version, updated_at FROM drawing_pages WHERE drawing_id=$1 ORDER BY position, id`, id)
	if err != nil {
		return d, err
	}
	d.Pages, err = pgx.CollectRows(rows, pgx.RowToStructByPos[PageMeta])
	return d, err
}

func cleanTitle(t string) (string, error) {
	t = strings.Join(strings.Fields(t), " ")
	if t == "" || len([]rune(t)) > 200 {
		return "", invalid("title must be 1–200 characters")
	}
	return t, nil
}

type DrawingInput struct {
	Title *string         `json:"title"`
	Mode  *string         `json:"mode"`
	Scene json.RawMessage `json:"scene"` // optional first-page scene (imports)
}

func (s *Service) Create(ctx context.Context, in DrawingInput) (Drawing, error) {
	title := "Untitled drawing"
	if in.Title != nil {
		var err error
		if title, err = cleanTitle(*in.Title); err != nil {
			return Drawing{}, err
		}
	}
	mode := "sketch"
	if in.Mode != nil {
		if *in.Mode != "sketch" && *in.Mode != "clean" {
			return Drawing{}, invalid("mode must be sketch or clean")
		}
		mode = *in.Mode
	}
	scene, text := []byte(`{"elements":[],"appState":{}}`), ""
	if len(in.Scene) > 0 {
		var err error
		if scene, text, err = normaliseScene(in.Scene); err != nil {
			return Drawing{}, err
		}
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO drawings (title, mode) VALUES ($1,$2) RETURNING id`, title, mode).Scan(&id); err != nil {
			return err
		}
		var pid int64
		if err := tx.QueryRow(ctx, `INSERT INTO drawing_pages (drawing_id, name, scene, text) VALUES ($1,'Page 1',$2,$3) RETURNING id`,
			id, scene, text).Scan(&pid); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO drawing_versions (page_id, version, scene, created_at, updated_at) VALUES ($1,1,$2,$3,$3)`, pid, scene, s.now()); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "drawing", id, "created", map[string]any{"title": title})
	})
	if err != nil {
		return Drawing{}, err
	}
	return s.Get(ctx, id)
}

func (s *Service) Update(ctx context.Context, id int64, in DrawingInput) (Drawing, error) {
	var title *string
	if in.Title != nil {
		t, err := cleanTitle(*in.Title)
		if err != nil {
			return Drawing{}, err
		}
		title = &t
	}
	if in.Mode != nil && *in.Mode != "sketch" && *in.Mode != "clean" {
		return Drawing{}, invalid("mode must be sketch or clean")
	}
	tag, err := s.DB.Exec(ctx, `UPDATE drawings SET title=coalesce($2, title), mode=coalesce($3, mode), updated_at=now() WHERE id=$1`, id, title, in.Mode)
	if err != nil {
		return Drawing{}, err
	}
	if tag.RowsAffected() == 0 {
		return Drawing{}, pgx.ErrNoRows
	}
	return s.Get(ctx, id)
}

func (s *Service) Delete(ctx context.Context, id int64) error {
	tag, err := s.DB.Exec(ctx, `DELETE FROM drawings WHERE id=$1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM links WHERE (src_type='drawing' AND src_id=$1) OR (dst_type='drawing' AND dst_id=$1)`, id)
	return activity.Record(ctx, s.DB, "drawing", id, "deleted", nil)
}

// --- scenes ---

// Only these appState keys are persisted; the rest (selection, zoom, open
// menus, collaborators) is per-session UI state.
var keepAppState = map[string]bool{"viewBackgroundColor": true, "gridSize": true, "gridStep": true, "gridModeEnabled": true}

// normaliseScene validates a scene, strips UI state and deleted elements, and
// extracts element text for search.
func normaliseScene(raw json.RawMessage) ([]byte, string, error) {
	if len(raw) > maxScene {
		return nil, "", invalid("drawing is too large (10 MB max)")
	}
	var sc struct {
		Elements []map[string]any `json:"elements"`
		AppState map[string]any   `json:"appState"`
	}
	if err := json.Unmarshal(raw, &sc); err != nil {
		return nil, "", invalid("scene must be a JSON object with an elements array")
	}
	if sc.Elements == nil {
		sc.Elements = []map[string]any{}
	}
	if len(sc.Elements) > 20000 {
		return nil, "", invalid("too many elements (20,000 max)")
	}
	kept := make([]map[string]any, 0, len(sc.Elements))
	var text []string
	for _, e := range sc.Elements {
		if del, _ := e["isDeleted"].(bool); del {
			continue
		}
		if _, ok := e["type"].(string); !ok {
			return nil, "", invalid("every element needs a type")
		}
		if t, ok := e["text"].(string); ok && strings.TrimSpace(t) != "" {
			text = append(text, t)
		}
		kept = append(kept, e)
	}
	app := map[string]any{}
	for k, v := range sc.AppState {
		if keepAppState[k] {
			app[k] = v
		}
	}
	out, err := json.Marshal(map[string]any{"elements": kept, "appState": app})
	if err != nil {
		return nil, "", err
	}
	joined := strings.Join(text, "\n")
	if len(joined) > 200_000 {
		joined = joined[:200_000]
	}
	return out, joined, nil
}

type Page struct {
	PageMeta
	DrawingID int64           `json:"drawing_id"`
	Scene     json.RawMessage `json:"scene"`
}

func (s *Service) Page(ctx context.Context, id int64) (Page, error) {
	var p Page
	err := s.DB.QueryRow(ctx, `SELECT id, name, position, version, updated_at, drawing_id, scene FROM drawing_pages WHERE id=$1`, id).
		Scan(&p.ID, &p.Name, &p.Position, &p.Version, &p.UpdatedAt, &p.DrawingID, &p.Scene)
	return p, err
}

type PageInput struct {
	Name     *string         `json:"name"`
	Scene    json.RawMessage `json:"scene"`
	Position *int            `json:"position"`
	Version  int             `json:"version"` // expected current version when saving a scene
}

func cleanName(n string) (string, error) {
	n = strings.TrimSpace(n)
	if n == "" || len([]rune(n)) > 60 {
		return "", invalid("page name must be 1–60 characters")
	}
	return n, nil
}

func (s *Service) AddPage(ctx context.Context, drawingID int64, in PageInput) (Page, error) {
	name := ""
	if in.Name != nil {
		var err error
		if name, err = cleanName(*in.Name); err != nil {
			return Page{}, err
		}
	}
	scene, text := []byte(`{"elements":[],"appState":{}}`), ""
	if len(in.Scene) > 0 {
		var err error
		if scene, text, err = normaliseScene(in.Scene); err != nil {
			return Page{}, err
		}
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM drawing_pages WHERE drawing_id=$1`, drawingID).Scan(&n); err != nil {
			return err
		}
		if n >= 50 {
			return invalid("a drawing can have at most 50 pages")
		}
		if name == "" {
			name = fmt.Sprintf("Page %d", n+1)
		}
		if err := tx.QueryRow(ctx, `INSERT INTO drawing_pages (drawing_id, name, position, scene, text)
			SELECT $1, $2, coalesce(max(position) + 1, 0), $3, $4 FROM drawing_pages WHERE drawing_id=$1 RETURNING id`,
			drawingID, name, scene, text).Scan(&id); err != nil {
			if strings.Contains(err.Error(), "foreign key") {
				return pgx.ErrNoRows
			}
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO drawing_versions (page_id, version, scene, created_at, updated_at) VALUES ($1,1,$2,$3,$3)`, id, scene, s.now()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE drawings SET updated_at=now() WHERE id=$1`, drawingID)
		return err
	})
	if err != nil {
		return Page{}, err
	}
	return s.Page(ctx, id)
}

// UpdatePage renames/reorders a page or saves its scene. Scene saves need the
// version the client loaded; a mismatch returns ErrConflict.
func (s *Service) UpdatePage(ctx context.Context, id int64, in PageInput) (PageMeta, error) {
	var meta PageMeta
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var drawingID int64
		var version int
		if err := tx.QueryRow(ctx, `SELECT drawing_id, version FROM drawing_pages WHERE id=$1 FOR UPDATE`, id).Scan(&drawingID, &version); err != nil {
			return err
		}
		if in.Name != nil {
			n, err := cleanName(*in.Name)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE drawing_pages SET name=$2 WHERE id=$1`, id, n); err != nil {
				return err
			}
		}
		if in.Position != nil {
			if _, err := tx.Exec(ctx, `UPDATE drawing_pages SET position=$2 WHERE id=$1`, id, *in.Position); err != nil {
				return err
			}
		}
		if len(in.Scene) > 0 {
			if in.Version != version {
				return fmt.Errorf("%w: this drawing was changed elsewhere (version %d, you have %d)", ErrConflict, version, in.Version)
			}
			scene, text, err := normaliseScene(in.Scene)
			if err != nil {
				return err
			}
			now := s.now()
			next := version + 1
			if _, err := tx.Exec(ctx, `UPDATE drawing_pages SET scene=$2, text=$3, version=$4, updated_at=$5 WHERE id=$1`, id, scene, text, next, now); err != nil {
				return err
			}
			tag, err := tx.Exec(ctx, `UPDATE drawing_versions SET scene=$2, version=$3, updated_at=$4
				WHERE id = (SELECT id FROM drawing_versions WHERE page_id=$1 ORDER BY version DESC LIMIT 1)
				  AND updated_at > $5 AND version > 1`, id, scene, next, now, now.Add(-versionWindow))
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				if _, err := tx.Exec(ctx, `INSERT INTO drawing_versions (page_id, version, scene, created_at, updated_at) VALUES ($1,$2,$3,$4,$4)`, id, next, scene, now); err != nil {
					return err
				}
				// Keep the newest 100 snapshots per page.
				if _, err := tx.Exec(ctx, `DELETE FROM drawing_versions WHERE page_id=$1 AND id NOT IN
					(SELECT id FROM drawing_versions WHERE page_id=$1 ORDER BY version DESC LIMIT 100)`, id); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE drawings SET updated_at=$2 WHERE id=$1`, drawingID, now); err != nil {
				return err
			}
		}
		return tx.QueryRow(ctx, `SELECT id, name, position, version, updated_at FROM drawing_pages WHERE id=$1`, id).
			Scan(&meta.ID, &meta.Name, &meta.Position, &meta.Version, &meta.UpdatedAt)
	})
	return meta, err
}

func (s *Service) DeletePage(ctx context.Context, id int64) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var drawingID int64
		var n int
		if err := tx.QueryRow(ctx, `SELECT p.drawing_id, (SELECT count(*) FROM drawing_pages WHERE drawing_id=p.drawing_id)
			FROM drawing_pages p WHERE p.id=$1`, id).Scan(&drawingID, &n); err != nil {
			return err
		}
		if n <= 1 {
			return fmt.Errorf("%w: a drawing needs at least one page", ErrConflict)
		}
		_, err := tx.Exec(ctx, `DELETE FROM drawing_pages WHERE id=$1`, id)
		return err
	})
}

type Version struct {
	ID        int64           `json:"id"`
	Version   int             `json:"version"`
	Scene     json.RawMessage `json:"scene,omitempty"`
	CreatedAt time.Time       `json:"created_at"`
	UpdatedAt time.Time       `json:"updated_at"`
	Elements  int             `json:"elements"`
}

func (s *Service) Versions(ctx context.Context, pageID int64) ([]Version, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, version, NULL::jsonb, created_at, updated_at, jsonb_array_length(scene->'elements')
		FROM drawing_versions WHERE page_id=$1 ORDER BY version DESC`, pageID)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Version])
	if out == nil {
		out = []Version{}
	}
	return out, err
}

func (s *Service) VersionScene(ctx context.Context, pageID, versionID int64) (Version, error) {
	var v Version
	err := s.DB.QueryRow(ctx, `SELECT id, version, scene, created_at, updated_at, jsonb_array_length(scene->'elements')
		FROM drawing_versions WHERE page_id=$1 AND id=$2`, pageID, versionID).Scan(&v.ID, &v.Version, &v.Scene, &v.CreatedAt, &v.UpdatedAt, &v.Elements)
	return v, err
}

// --- files ---

var imageTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/svg+xml": true}

func (s *Service) PutFile(ctx context.Context, drawingID int64, fileID, mime string, r io.Reader) error {
	if !imageTypes[mime] {
		return invalid("unsupported image type %q", mime)
	}
	sha, _, err := s.Files.Put(ctx, s.DB, r, maxImage)
	if err != nil {
		return invalid("image too large (5 MB max)")
	}
	_, err = s.DB.Exec(ctx, `INSERT INTO drawing_files (drawing_id, file_id, file_sha256, mime_type) VALUES ($1,$2,$3,$4)
		ON CONFLICT (drawing_id, file_id) DO NOTHING`, drawingID, fileID, sha, mime)
	if err != nil {
		if strings.Contains(err.Error(), "foreign key") {
			return pgx.ErrNoRows
		}
		if strings.Contains(err.Error(), "drawing_files_id_format") {
			return invalid("bad file id")
		}
	}
	return err
}

func (s *Service) File(ctx context.Context, drawingID int64, fileID string) (sha, mime string, err error) {
	err = s.DB.QueryRow(ctx, `SELECT file_sha256, mime_type FROM drawing_files WHERE drawing_id=$1 AND file_id=$2`, drawingID, fileID).Scan(&sha, &mime)
	return
}

func (s *Service) FileIDs(ctx context.Context, drawingID int64) ([]string, error) {
	rows, err := s.DB.Query(ctx, `SELECT file_id FROM drawing_files WHERE drawing_id=$1`, drawingID)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if out == nil {
		out = []string{}
	}
	return out, err
}

// PutThumb saves the drawing's picture. pageID and version say which first
// page it shows (0 = unknown, so the list treats it as stale and redraws it).
func (s *Service) PutThumb(ctx context.Context, drawingID, pageID int64, version int, r io.Reader) error {
	sha, _, err := s.Files.Put(ctx, s.DB, r, maxThumb)
	if err != nil {
		return invalid("thumbnail too large")
	}
	tag, err := s.DB.Exec(ctx, `UPDATE drawings SET thumb_sha256=$2, thumb_page_id=nullif($3, 0), thumb_version=nullif($4, 0) WHERE id=$1`,
		drawingID, sha, pageID, version)
	if err == nil && tag.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	return err
}

func (s *Service) Thumb(ctx context.Context, drawingID int64) (string, error) {
	var sha *string
	err := s.DB.QueryRow(ctx, `SELECT thumb_sha256 FROM drawings WHERE id=$1`, drawingID).Scan(&sha)
	if err == nil && sha == nil {
		err = pgx.ErrNoRows
	}
	if err != nil {
		return "", err
	}
	return *sha, nil
}

// ResolveDrawing implements entity.Resolver for "drawing".
func (s *Service) ResolveDrawing(ctx context.Context, id int64) (string, string, error) {
	var title string
	err := s.DB.QueryRow(ctx, `SELECT title FROM drawings WHERE id=$1`, id).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", fmt.Errorf("drawing %d: %w", id, entity.ErrNotFound)
	}
	return title, fmt.Sprintf("/canvas/%d", id), err
}
