// Package notify stores in-app notifications (a ticket or task assigned to
// you, …) and serves each person their own list.
package notify

import (
	"context"

	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// DBTX is satisfied by a pool or a transaction.
type DBTX interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// Send records a notification for one person. Telling someone about their
// own action is pointless, so actor == user is skipped.
func Send(ctx context.Context, db DBTX, userID, actorID int64, kind, title, body, href string) error {
	if userID == 0 || userID == actorID {
		return nil
	}
	if r := []rune(title); len(r) > 300 {
		title = string(r[:300])
	}
	var actor *int64
	if actorID != 0 {
		actor = &actorID
	}
	_, err := db.Exec(ctx, `INSERT INTO notifications (user_id, kind, title, body, href, actor_id) VALUES ($1,$2,$3,$4,$5,$6)`,
		userID, kind, title, body, href, actor)
	return err
}

type Notification struct {
	ID        int64      `json:"id"`
	Kind      string     `json:"kind"`
	Title     string     `json:"title"`
	Body      string     `json:"body"`
	Href      string     `json:"href"`
	Actor     string     `json:"actor"`
	ReadAt    *time.Time `json:"read_at"`
	CreatedAt time.Time  `json:"created_at"`
}

type Handler struct{ DB *pgxpool.Pool }

func (h *Handler) Routes(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/notifications", wrap(h.list))
	mux.HandleFunc("GET /api/notifications/unread", wrap(h.unread))
	mux.HandleFunc("POST /api/notifications/{id}/read", wrap(h.read))
	mux.HandleFunc("POST /api/notifications/read-all", wrap(h.readAll))
}

// list: newest first, ?unread=1 for unread only, ?before=<id> to page.
func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	uid := access.User(r.Context())
	q := r.URL.Query()
	var before *int64
	if v, err := strconv.ParseInt(q.Get("before"), 10, 64); err == nil {
		before = &v
	}
	rows, err := h.DB.Query(r.Context(), `SELECT n.id, n.kind, n.title, n.body, n.href,
		coalesce(nullif(a.name, ''), a.email, ''), n.read_at, n.created_at
		FROM notifications n LEFT JOIN users a ON a.id = n.actor_id
		WHERE n.user_id=$1 AND (NOT $2 OR n.read_at IS NULL) AND ($3::bigint IS NULL OR n.id < $3)
		ORDER BY n.id DESC LIMIT 50`, uid, q.Get("unread") == "1", before)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Notification])
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if items == nil {
		items = []Notification{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) unread(w http.ResponseWriter, r *http.Request) {
	var n int
	if err := h.DB.QueryRow(r.Context(), `SELECT count(*) FROM notifications WHERE user_id=$1 AND read_at IS NULL`, access.User(r.Context())).Scan(&n); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"count": n})
}

func (h *Handler) read(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	tag, err := h.DB.Exec(r.Context(), `UPDATE notifications SET read_at = coalesce(read_at, now()) WHERE id=$1 AND user_id=$2`, id, access.User(r.Context()))
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) readAll(w http.ResponseWriter, r *http.Request) {
	if _, err := h.DB.Exec(r.Context(), `UPDATE notifications SET read_at = now() WHERE user_id=$1 AND read_at IS NULL`, access.User(r.Context())); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
