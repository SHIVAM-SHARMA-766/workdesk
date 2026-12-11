// Package tags manages global tags and their attachment to entities.
package tags

import (
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Tag struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	Color     string    `json:"color"`
	CreatedAt time.Time `json:"created_at"`
}

type Handler struct{ DB *pgxpool.Pool }

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

type tagInput struct {
	Name  string `json:"name"`
	Color string `json:"color"`
}

func (in *tagInput) validate() error {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len([]rune(in.Name)) > 64 {
		return httpx.NewError(http.StatusBadRequest, "invalid_name", "Tag name must be 1–64 characters.")
	}
	if in.Color == "" {
		in.Color = "#64748b"
	}
	if !hexColor.MatchString(in.Color) {
		return httpx.NewError(http.StatusBadRequest, "invalid_color", "Color must look like #1a2b3c.")
	}
	return nil
}

func scanTags(rows pgx.Rows) ([]Tag, error) {
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Tag])
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	rows, err := h.DB.Query(r.Context(), `SELECT id, name, color, created_at FROM tags ORDER BY lower(name)`)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	items, err := scanTags(rows)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	var in tagInput
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := in.validate(); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var t Tag
	err := h.DB.QueryRow(r.Context(), `INSERT INTO tags (name, color) VALUES ($1,$2) RETURNING id, name, color, created_at`,
		in.Name, in.Color).Scan(&t.ID, &t.Name, &t.Color, &t.CreatedAt)
	if err != nil {
		httpx.Fail(w, r, mapErr(err))
		return
	}
	_ = activity.Record(r.Context(), h.DB, "tag", t.ID, "created", map[string]any{"name": t.Name})
	httpx.JSON(w, http.StatusCreated, t)
}

func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	var in tagInput
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := in.validate(); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var t Tag
	err = h.DB.QueryRow(r.Context(), `UPDATE tags SET name=$2, color=$3 WHERE id=$1 RETURNING id, name, color, created_at`,
		id, in.Name, in.Color).Scan(&t.ID, &t.Name, &t.Color, &t.CreatedAt)
	if err != nil {
		httpx.Fail(w, r, mapErr(err))
		return
	}
	_ = activity.Record(r.Context(), h.DB, "tag", t.ID, "updated", map[string]any{"name": t.Name})
	httpx.JSON(w, http.StatusOK, t)
}

func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	var name string
	if err := h.DB.QueryRow(r.Context(), `DELETE FROM tags WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
		httpx.Fail(w, r, mapErr(err))
		return
	}
	_ = activity.Record(r.Context(), h.DB, "tag", id, "deleted", map[string]any{"name": name})
	w.WriteHeader(http.StatusNoContent)
}

func mapErr(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return httpx.ErrNotFound
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return httpx.NewError(http.StatusConflict, "duplicate", "A tag with that name already exists.")
	}
	return err
}
