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

// Event is a kind of notification people can choose how to receive.
type Event struct {
	Key   string   `json:"key"`
	Label string   `json:"label"`
	Hint  string   `json:"hint"`
	App   bool     `json:"app"`   // default in-app
	Email bool     `json:"email"` // default by email
	Kinds []string `json:"-"`
	// Locked: the workspace decides for everyone, whatever people chose.
	AppLocked   bool `json:"app_locked"`
	EmailLocked bool `json:"email_locked"`
}

// Events, in the order Profile shows them.
var Events = []Event{
	{Key: "assigned", Label: "Assigned to me", Hint: "A ticket or task is given to you, by a person or a rule.", App: true, Email: true, Kinds: []string{"ticket_assigned", "issue_assigned"}},
	{Key: "ticket_reply", Label: "Customer replied", Hint: "A new email on a ticket you own (or, unassigned, one your team covers).", App: true, Email: true, Kinds: []string{"ticket_reply"}},
	{Key: "ticket_new", Label: "New ticket for my team", Hint: "A new ticket arrives for a client or group one of your teams covers.", App: true, Email: false, Kinds: []string{"ticket_new"}},
	{Key: "watching", Label: "Tickets I watch", Hint: "Replies, notes, status and owner changes on tickets you watch, and being added as a watcher.", App: true, Email: true, Kinds: []string{"ticket_watch"}},
	{Key: "mention", Label: "Mentioned", Hint: "Someone @mentions you in a ticket note or a task comment.", App: true, Email: true, Kinds: []string{"mention"}},
	{Key: "automation", Label: "Automation alerts", Hint: "An automation rule asks for your attention on a ticket.", App: true, Email: true, Kinds: []string{"automation"}},
	{Key: "due", Label: "Due dates", Hint: "A ticket you own passes the due date set on it.", App: true, Email: true, Kinds: []string{"ticket_due"}},
	{Key: "sla", Label: "SLA reminders and escalations", Hint: "A response or resolution is about to be due, or is overdue.", App: true, Email: true, Kinds: []string{"sla_reminder", "sla_breach"}},
}

// EventOf maps a notification kind to its event (nil: always delivered).
func EventOf(kind string) *Event {
	for i := range Events {
		for _, k := range Events[i].Kinds {
			if k == kind {
				return &Events[i]
			}
		}
	}
	return nil
}

// Send records a notification for one person, the way they get this kind
// (in-app, email, both or neither): what the workspace locked, else their own
// choice, else the workspace default, else the built-in one. Telling someone about their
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
	key, app, email := "", true, true
	if e := EventOf(kind); e != nil {
		key, app, email = e.Key, e.App, e.Email
	}
	_, err := db.Exec(ctx, `INSERT INTO notifications (user_id, kind, title, body, href, actor_id, in_app, email_state)
		SELECT u.id, $2, $3, $4, $5, $6, p.app, CASE WHEN p.email THEN '' ELSE 'skipped' END
		FROM users u LEFT JOIN notify_rules r ON r.event = $7, LATERAL (SELECT
			CASE WHEN r.app_locked THEN r.app ELSE coalesce((u.notify_prefs->$7->>'app')::boolean, r.app, $8) END AS app,
			CASE WHEN r.email_locked THEN r.email ELSE coalesce((u.notify_prefs->$7->>'email')::boolean, r.email, $9) END AS email) p
		WHERE u.id = $1 AND (p.app OR p.email)`,
		userID, kind, title, body, href, actor, key, app, email)
	return err
}

// Prefs is a person's choice per event key, defaults filled in.
type Prefs map[string]struct {
	App   bool `json:"app"`
	Email bool `json:"email"`
}

// FillPrefs returns what someone gets: stored choices over the defaults of
// the events (see Load), except where the workspace locked the answer.
func FillPrefs(events []Event, stored map[string]map[string]bool) Prefs {
	out := Prefs{}
	for _, e := range events {
		v := out[e.Key]
		v.App, v.Email = e.App, e.Email
		if s, ok := stored[e.Key]; ok {
			if a, ok := s["app"]; ok && !e.AppLocked {
				v.App = a
			}
			if m, ok := s["email"]; ok && !e.EmailLocked {
				v.Email = m
			}
		}
		out[e.Key] = v
	}
	return out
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

type Handler struct {
	DB *pgxpool.Pool
	// IsAdmin says who may see and change the workspace's defaults.
	IsAdmin func(*http.Request) bool
}

func (h *Handler) Routes(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/notifications", wrap(h.list))
	mux.HandleFunc("GET /api/notifications/unread", wrap(h.unread))
	mux.HandleFunc("GET /api/notifications/events", wrap(h.events))
	mux.HandleFunc("POST /api/notifications/{id}/read", wrap(h.read))
	mux.HandleFunc("POST /api/notifications/read-all", wrap(h.readAll))
	mux.HandleFunc("GET /api/settings/notifications", wrap(h.workspace))
	mux.HandleFunc("PATCH /api/settings/notifications/{event}", wrap(h.setRule))
	mux.HandleFunc("DELETE /api/settings/notifications", wrap(h.resetRules))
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
		WHERE n.user_id=$1 AND n.in_app AND (NOT $2 OR n.read_at IS NULL) AND ($3::bigint IS NULL OR n.id < $3)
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
	if err := h.DB.QueryRow(r.Context(), `SELECT count(*) FROM notifications WHERE user_id=$1 AND in_app AND read_at IS NULL`, access.User(r.Context())).Scan(&n); err != nil {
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

// events lists what Profile offers, with the signed-in person's choices.
func (h *Handler) events(w http.ResponseWriter, r *http.Request) {
	var stored map[string]map[string]bool
	if err := h.DB.QueryRow(r.Context(), `SELECT notify_prefs FROM users WHERE id=$1`, access.User(r.Context())).Scan(&stored); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	events, err := Load(r.Context(), h.DB)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": events, "prefs": FillPrefs(events, stored)})
}
