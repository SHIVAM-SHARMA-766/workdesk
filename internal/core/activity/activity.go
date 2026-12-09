// Package activity records and lists the append-only activity stream.
package activity

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// DBTX is satisfied by *pgxpool.Pool and pgx.Tx, so callers can record inside a transaction.
type DBTX interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

type Event struct {
	ID         int64           `json:"id"`
	EntityType string          `json:"entity_type"`
	EntityID   int64           `json:"entity_id"`
	Action     string          `json:"action"`
	Data       json.RawMessage `json:"data"`
	IP         *string         `json:"ip,omitempty"`
	At         time.Time       `json:"at"`
}

func Record(ctx context.Context, db DBTX, entityType string, entityID int64, action string, data map[string]any) error {
	if data == nil {
		data = map[string]any{}
	}
	b, err := json.Marshal(data)
	if err != nil {
		return err
	}
	var ip *string
	if a := httpx.ClientIP(ctx); a.IsValid() {
		s := a.String()
		ip = &s
	}
	_, err = db.Exec(ctx, `INSERT INTO activity (entity_type, entity_id, action, data, ip) VALUES ($1,$2,$3,$4,$5::inet)`,
		entityType, entityID, action, b, ip)
	return err
}

type Handler struct {
	DB *pgxpool.Pool
	// Viewer returns the caller's user id and whether they are an admin.
	// Non-admins never see account or settings events (sign-ins, IPs) other
	// than their own. nil means everything is visible (tests, CLI).
	Viewer func(r *http.Request) (userID int64, admin bool)
}

// List returns recent events, optionally filtered by entity, newest first.
// GET /api/activity?entity_type=&entity_id=&before=&limit=
func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var before *int64
	if v, err := strconv.ParseInt(q.Get("before"), 10, 64); err == nil {
		before = &v
	}
	var etype *string
	var eid *int64
	if v := q.Get("entity_type"); v != "" {
		etype = &v
		if id, err := strconv.ParseInt(q.Get("entity_id"), 10, 64); err == nil {
			eid = &id
		}
	}
	restricted, self := false, int64(0)
	if h.Viewer != nil {
		uid, admin := h.Viewer(r)
		restricted, self = !admin, uid
	}
	rows, err := h.DB.Query(r.Context(), `
		SELECT id, entity_type, entity_id, action, data, host(ip), at FROM activity
		WHERE ($1::text IS NULL OR entity_type = $1)
		  AND ($2::bigint IS NULL OR entity_id = $2)
		  AND ($3::bigint IS NULL OR id < $3)
		  AND (NOT $5 OR entity_type <> 'settings')
		  AND (NOT $5 OR entity_type <> 'user' OR entity_id = $6)
		ORDER BY id DESC LIMIT $4`, etype, eid, before, limit, restricted, self)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	events, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Event, error) {
		var e Event
		err := row.Scan(&e.ID, &e.EntityType, &e.EntityID, &e.Action, &e.Data, &e.IP, &e.At)
		return e, err
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": events})
}
