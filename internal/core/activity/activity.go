// Package activity records and lists the append-only activity stream.
package activity

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// DBTX is satisfied by *pgxpool.Pool and pgx.Tx, so callers can record inside a transaction.
type DBTX interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Recorded is what an OnRecord hook hears about each event.
type Recorded struct {
	EntityType string
	EntityID   int64
	Action     string
	Data       map[string]any
}

var onRecord atomic.Pointer[func(context.Context, DBTX, Recorded) error]

// OnRecord sets a hook that runs after every recorded event, on the same
// connection or transaction (webhooks queue their deliveries here, so a
// change that rolls back sends nothing). nil removes it.
func OnRecord(fn func(context.Context, DBTX, Recorded) error) {
	if fn == nil {
		onRecord.Store(nil)
		return
	}
	onRecord.Store(&fn)
}

type Event struct {
	ID         int64           `json:"id"`
	EntityType string          `json:"entity_type"`
	EntityID   int64           `json:"entity_id"`
	Action     string          `json:"action"`
	Data       json.RawMessage `json:"data"`
	IP         *string         `json:"ip,omitempty"`
	At         time.Time       `json:"at"`
	ActorID    *int64          `json:"actor_id"`
	ActorName  string          `json:"actor_name"`
}

func Record(ctx context.Context, db DBTX, entityType string, entityID int64, action string, data map[string]any) error {
	if data == nil {
		data = map[string]any{}
	}
	if v := access.Via(ctx); v != "" {
		if _, ok := data["via"]; !ok {
			data["via"] = v
		}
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
	// The signed-in person, if any (0 outside a request: jobs, rules, CLI).
	_, err = db.Exec(ctx, `INSERT INTO activity (entity_type, entity_id, action, data, ip, actor_id)
		VALUES ($1,$2,$3,$4,$5::inet, nullif($6::bigint, 0))`,
		entityType, entityID, action, b, ip, access.User(ctx))
	if err != nil {
		return err
	}
	if fn := onRecord.Load(); fn != nil {
		return (*fn)(ctx, db, Recorded{EntityType: entityType, EntityID: entityID, Action: action, Data: data})
	}
	return nil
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
	sc := access.From(r.Context())
	restricted, self := false, int64(0)
	if h.Viewer != nil {
		uid, admin := h.Viewer(r)
		restricted, self = !admin, uid
	}
	rows, err := h.DB.Query(r.Context(), `
		SELECT a.id, a.entity_type, a.entity_id, a.action, a.data, host(a.ip), a.at, a.actor_id, coalesce(nullif(u.name, ''), u.email, '')
		FROM activity a LEFT JOIN users u ON u.id = a.actor_id
		WHERE ($1::text IS NULL OR entity_type = $1)
		  AND ($2::bigint IS NULL OR entity_id = $2)
		  AND ($3::bigint IS NULL OR a.id < $3)
		  AND (NOT $5 OR entity_type <> 'settings')
		  AND (NOT $5 OR entity_type <> 'user' OR entity_id = $6)
		  -- Module access and item scopes (ticket projects, boards, spaces).
		  AND (entity_type <> 'ticket' OR ($7 AND ($8::bigint[] IS NULL OR entity_id IN (SELECT id FROM tickets WHERE project_id = ANY($8)))))
		  AND (entity_type NOT IN ('issue', 'project', 'sprint') OR ($9 AND ($10::bigint[] IS NULL OR
		       (entity_type = 'issue' AND entity_id IN (SELECT id FROM issues WHERE project_id = ANY($10))) OR
		       (entity_type = 'project' AND entity_id = ANY($10)) OR
		       (entity_type = 'sprint' AND entity_id IN (SELECT id FROM sprints WHERE project_id = ANY($10))))))
		  AND (entity_type <> 'page' OR ($11 AND ($12::bigint[] IS NULL OR entity_id IN (SELECT id FROM pages WHERE space_id = ANY($12)))))
		  AND (entity_type <> 'drawing' OR $13)
		  -- Journal pages are private to their writer, admins included.
		  AND (entity_type <> 'page' OR entity_id NOT IN (SELECT id FROM pages WHERE owner_id IS NOT NULL AND owner_id IS DISTINCT FROM nullif($15::bigint, 0)))
		  AND (entity_type NOT IN ('contact', 'company', 'application') OR $14)
		ORDER BY a.id DESC LIMIT $4`, etype, eid, before, limit, restricted, self,
		sc.Can("tickets"), limitArg(sc, access.Tickets), sc.Can("boards"), limitArg(sc, access.Boards),
		sc.Can("kb"), limitArg(sc, access.KB), sc.Can("canvas"), sc.Can("contacts"), access.User(r.Context()))
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	events, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Event, error) {
		var e Event
		err := row.Scan(&e.ID, &e.EntityType, &e.EntityID, &e.Action, &e.Data, &e.IP, &e.At, &e.ActorID, &e.ActorName)
		return e, err
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": events})
}

func limitArg(sc *access.Scope, module string) []int64 {
	if ids, ok := sc.Limit(module); ok {
		return ids
	}
	return nil
}
