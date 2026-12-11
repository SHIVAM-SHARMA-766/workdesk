package helpdesk

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Template is a canned reply. Variables such as {{requester.first_name}} are
// filled in by the client when inserted, so the user can edit before sending.
type Template struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type templateInput struct {
	Name string `json:"name"`
	Body string `json:"body"`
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
	rows, err := s.DB.Query(ctx, `SELECT id, name, body, created_at, updated_at FROM reply_templates ORDER BY lower(name)`)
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
	if err := in.validate(); err != nil {
		fail(w, r, err)
		return
	}
	var row pgx.Row
	status := http.StatusCreated
	if r.PathValue("id") == "" {
		row = h.Svc.DB.QueryRow(r.Context(), `INSERT INTO reply_templates (name, body) VALUES ($1,$2)
			RETURNING id, name, body, created_at, updated_at`, in.Name, in.Body)
	} else {
		id, err := pathID(r, "id")
		if err != nil {
			fail(w, r, err)
			return
		}
		status = http.StatusOK
		row = h.Svc.DB.QueryRow(r.Context(), `UPDATE reply_templates SET name=$2, body=$3, updated_at=now() WHERE id=$1
			RETURNING id, name, body, created_at, updated_at`, id, in.Name, in.Body)
	}
	var t Template
	if err := row.Scan(&t.ID, &t.Name, &t.Body, &t.CreatedAt, &t.UpdatedAt); err != nil {
		if strings.Contains(err.Error(), "23505") {
			fail(w, r, httpx.NewError(http.StatusConflict, "duplicate", "A template with that name exists."))
			return
		}
		fail(w, r, err)
		return
	}
	_ = activity.Record(r.Context(), h.Svc.DB, "reply_template", t.ID, map[bool]string{true: "created", false: "updated"}[status == http.StatusCreated], map[string]any{"name": t.Name})
	httpx.JSON(w, status, t)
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
