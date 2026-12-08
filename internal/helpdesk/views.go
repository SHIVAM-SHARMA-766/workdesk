package helpdesk

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// SavedView is a named inbox filter (folder + mailbox + search + tag).
type SavedView struct {
	ID        int64             `json:"id"`
	Name      string            `json:"name"`
	Params    map[string]string `json:"params"`
	Position  int               `json:"position"`
	CreatedAt time.Time         `json:"created_at"`
}

var viewParamKeys = map[string]bool{"view": true, "mailbox": true, "q": true, "tag": true, "project": true, "group": true, "status": true, "priority": true, "from": true, "to": true, "unread": true, "sort": true, "projects": true, "groups": true, "category": true, "due": true}

func scanView(row pgx.Row) (SavedView, error) {
	var v SavedView
	var params []byte
	err := row.Scan(&v.ID, &v.Name, &params, &v.Position, &v.CreatedAt)
	if err == nil {
		_ = json.Unmarshal(params, &v.Params)
	}
	return v, err
}

func (h *Handler) listViews(w http.ResponseWriter, r *http.Request) {
	rows, err := h.Svc.DB.Query(r.Context(), `SELECT id, name, params, position, created_at FROM saved_views ORDER BY position, id`)
	if err != nil {
		fail(w, r, err)
		return
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (SavedView, error) { return scanView(r) })
	if err != nil {
		fail(w, r, err)
		return
	}
	if items == nil {
		items = []SavedView{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) createView(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name   string            `json:"name"`
		Params map[string]string `json:"params"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len([]rune(in.Name)) > 60 {
		fail(w, r, badRequest("View name must be 1–60 characters."))
		return
	}
	clean := map[string]string{}
	for k, v := range in.Params {
		if viewParamKeys[k] && v != "" && len(v) <= 200 {
			clean[k] = v
		}
	}
	params, _ := json.Marshal(clean)
	v, err := scanView(h.Svc.DB.QueryRow(r.Context(), `INSERT INTO saved_views (name, params, position)
		VALUES ($1, $2, coalesce((SELECT max(position) + 1 FROM saved_views), 0)) RETURNING id, name, params, position, created_at`, in.Name, params))
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, v)
}

func (h *Handler) deleteView(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	tag, err := h.Svc.DB.Exec(r.Context(), `DELETE FROM saved_views WHERE id=$1`, id)
	if err != nil {
		fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		fail(w, r, httpx.ErrNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
