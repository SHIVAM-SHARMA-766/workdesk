package helpdesk

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Template is a canned reply. Variables such as {{requester.first_name}} are
// filled in by the client when inserted, so the user can edit before sending.
type Template struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	Body      string    `json:"body"`
	Folder    string    `json:"folder"` // "" = no folder
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type templateInput struct {
	Name   string `json:"name"`
	Body   string `json:"body"`
	Folder string `json:"folder"`
}

const templateCols = `id, name, body, folder, created_at, updated_at`

// folderName tidies a folder name: trimmed, inner spaces collapsed, at most
// 60 characters. An existing folder's spelling wins over a new casing, so
// "billing" lands in "Billing".
func (s *Service) folderName(ctx context.Context, q pgx.Tx, raw string) (string, error) {
	f := strings.Join(strings.Fields(raw), " ")
	if len([]rune(f)) > 60 {
		return "", badRequest("Folder name must be at most 60 characters.")
	}
	if f == "" {
		return "", nil
	}
	var have string
	err := q.QueryRow(ctx, `SELECT folder FROM reply_templates WHERE lower(folder)=lower($1) ORDER BY id LIMIT 1`, f).Scan(&have)
	if err == nil {
		return have, nil
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return f, nil
	}
	return "", err
}

func (in *templateInput) validate() error {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len([]rune(in.Name)) > 100 {
		return badRequest("Template name must be 1–100 characters.")
	}
	if strings.TrimSpace(in.Body) == "" {
		return badRequest("Template body is empty.")
	}
	return nil
}

func (s *Service) Templates(ctx context.Context) ([]Template, error) {
	// Folders A–Z, templates with no folder last.
	rows, err := s.DB.Query(ctx, `SELECT `+templateCols+` FROM reply_templates ORDER BY folder = '', lower(folder), lower(name)`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Template])
}

func (h *Handler) listTemplates(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.Templates(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	if items == nil {
		items = []Template{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) saveTemplate(w http.ResponseWriter, r *http.Request) {
	var in templateInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	var id int64
	if r.PathValue("id") != "" {
		var err error
		if id, err = pathID(r, "id"); err != nil {
			fail(w, r, err)
			return
		}
	}
	t, err := h.Svc.SaveTemplate(r.Context(), id, in)
	if err != nil {
		fail(w, r, err)
		return
	}
	status := http.StatusOK
	if id == 0 {
		status = http.StatusCreated
	}
	httpx.JSON(w, status, t)
}

// SaveTemplate creates (id 0) or changes a template.
func (s *Service) SaveTemplate(ctx context.Context, id int64, in templateInput) (*Template, error) {
	if err := in.validate(); err != nil {
		return nil, err
	}
	var t Template
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		folder, err := s.folderName(ctx, tx, in.Folder)
		if err != nil {
			return err
		}
		var row pgx.Row
		if id == 0 {
			row = tx.QueryRow(ctx, `INSERT INTO reply_templates (name, body, folder) VALUES ($1,$2,$3) RETURNING `+templateCols, in.Name, in.Body, folder)
		} else {
			row = tx.QueryRow(ctx, `UPDATE reply_templates SET name=$2, body=$3, folder=$4, updated_at=now() WHERE id=$1 RETURNING `+templateCols, id, in.Name, in.Body, folder)
		}
		return row.Scan(&t.ID, &t.Name, &t.Body, &t.Folder, &t.CreatedAt, &t.UpdatedAt)
	})
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return nil, httpx.NewError(http.StatusConflict, "duplicate", "A template with that name exists.")
	}
	if err != nil {
		return nil, err
	}
	_ = activity.Record(ctx, s.DB, "reply_template", t.ID, map[bool]string{true: "created", false: "updated"}[id == 0], map[string]any{"name": t.Name, "folder": t.Folder})
	return &t, nil
}

// RenameTemplateFolder moves every template in folder from into folder to
// (an existing folder merges; "" takes them out of any folder). It returns
// how many moved.
func (s *Service) RenameTemplateFolder(ctx context.Context, from, to string) (int, error) {
	from = strings.Join(strings.Fields(from), " ")
	if from == "" {
		return 0, badRequest("Pick a folder to rename.")
	}
	var moved []Template
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		// The new name may differ only in case: then keep the typed spelling.
		target := strings.Join(strings.Fields(to), " ")
		if !strings.EqualFold(target, from) {
			var err error
			if target, err = s.folderName(ctx, tx, to); err != nil {
				return err
			}
		} else if len([]rune(target)) > 60 {
			return badRequest("Folder name must be at most 60 characters.")
		}
		rows, err := tx.Query(ctx, `UPDATE reply_templates SET folder=$2, updated_at=now() WHERE lower(folder)=lower($1) AND folder <> $2 RETURNING `+templateCols, from, target)
		if err != nil {
			return err
		}
		moved, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Template])
		return err
	})
	if err != nil {
		return 0, err
	}
	for _, t := range moved {
		_ = activity.Record(ctx, s.DB, "reply_template", t.ID, "moved", map[string]any{"name": t.Name, "from": from, "to": t.Folder})
	}
	return len(moved), nil
}

func (h *Handler) renameTemplateFolder(w http.ResponseWriter, r *http.Request) {
	var in struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	n, err := h.Svc.RenameTemplateFolder(r.Context(), in.From, in.To)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"moved": n})
}

func (h *Handler) deleteTemplate(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var name string
	if err := h.Svc.DB.QueryRow(r.Context(), `DELETE FROM reply_templates WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
		fail(w, r, err)
		return
	}
	_ = activity.Record(r.Context(), h.Svc.DB, "reply_template", id, "deleted", map[string]any{"name": name})
	w.WriteHeader(http.StatusNoContent)
}
