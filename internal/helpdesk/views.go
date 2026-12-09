package helpdesk

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// SavedView is a named ticket filter ("My views"). Each person has their
// own; nobody else sees, changes or deletes them.
type SavedView struct {
	ID        int64             `json:"id"`
	Name      string            `json:"name"`
	Params    map[string]string `json:"params"`
	Position  int               `json:"position"`
	CreatedAt time.Time         `json:"created_at"`
	Count     int               `json:"count"` // tickets it matches right now
}

var viewParamKeys = map[string]bool{"view": true, "mailbox": true, "q": true, "tag": true, "project": true, "group": true, "status": true, "priority": true, "from": true, "to": true, "unread": true, "sort": true, "projects": true, "groups": true, "category": true, "due": true, "assignee": true, "team": true}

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
	rows, err := h.Svc.DB.Query(r.Context(), `SELECT id, name, params, position, created_at FROM saved_views WHERE user_id=$1 ORDER BY position, id`, access.User(r.Context()))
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
	for i := range items {
		if items[i].Count, err = h.Svc.CountTickets(r.Context(), filterFromValues(viewValues(items[i].Params))); err != nil {
			fail(w, r, err)
			return
		}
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
	params, _ := json.Marshal(cleanParams(in.Params))
	uid := access.User(r.Context())
	if uid == 0 {
		fail(w, r, httpx.ErrUnauthorized)
		return
	}
	v, err := scanView(h.Svc.DB.QueryRow(r.Context(), `INSERT INTO saved_views (name, params, position, user_id)
		VALUES ($1, $2, coalesce((SELECT max(position) + 1 FROM saved_views WHERE user_id=$3), 0), $3) RETURNING id, name, params, position, created_at`, in.Name, params, uid))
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
	tag, err := h.Svc.DB.Exec(r.Context(), `DELETE FROM saved_views WHERE id=$1 AND user_id=$2`, id, access.User(r.Context()))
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

func viewValues(p map[string]string) url.Values {
	v := url.Values{}
	for k, x := range p {
		v.Set(k, x)
	}
	return v
}

func cleanParams(in map[string]string) map[string]string {
	clean := map[string]string{}
	for k, v := range in {
		if (viewParamKeys[k] || isFieldParam(k)) && v != "" && len(v) <= 200 {
			clean[k] = v
		}
	}
	return clean
}

// updateView renames a view, replaces its filters ("update view with the
// current filters") or moves it; fields left out stay as they are.
func (h *Handler) updateView(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in struct {
		Name     *string            `json:"name"`
		Params   *map[string]string `json:"params"`
		Position *int               `json:"position"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	var name *string
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if n == "" || len([]rune(n)) > 60 {
			fail(w, r, badRequest("View name must be 1–60 characters."))
			return
		}
		name = &n
	}
	var params []byte
	if in.Params != nil {
		params, _ = json.Marshal(cleanParams(*in.Params))
	}
	v, err := scanView(h.Svc.DB.QueryRow(r.Context(), `UPDATE saved_views SET name=coalesce($2, name), params=coalesce($3::jsonb, params),
		position=coalesce($4, position) WHERE id=$1 AND user_id=$5 RETURNING id, name, params, position, created_at`, id, name, params, in.Position, access.User(r.Context())))
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, r, httpx.ErrNotFound)
		return
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	v.Count, _ = h.Svc.CountTickets(r.Context(), filterFromValues(viewValues(v.Params)))
	httpx.JSON(w, http.StatusOK, v)
}

// isFieldParam is a ticket-field filter key such as "f12".
func isFieldParam(k string) bool {
	if len(k) < 2 || len(k) > 12 || k[0] != 'f' {
		return false
	}
	_, err := strconv.ParseInt(k[1:], 10, 64)
	return err == nil
}
