package activity

import (
	"context"
	"encoding/csv"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// The audit log: every recorded event across the workspace for admins,
// filtered by person, area, action, dates and text, with the item each one
// is about named (even after it was deleted, from the name kept in the
// event), and a CSV export. Journal pages stay private to their writer.

// AuditEvent is an Event with the item it is about.
type AuditEvent struct {
	Event
	EntityLabel string `json:"entity_label"`
}

// AuditFilter narrows the log. Zero values mean "any".
type AuditFilter struct {
	ActorID  int64    // > 0 one person
	System   bool     // only automatic events (no person)
	Types    []string // entity types
	Action   string
	From, To *time.Time // [From, To)
	Text     string     // action, item, details, person or IP
	Before   int64      // id cursor
	Limit    int
}

var errAdminOnly = httpx.NewError(http.StatusForbidden, "admin_only", "Only admins can open the audit log.")

// entityLabel names the item an event is about; deleted items fall back to
// the name the event kept.
const entityLabel = `coalesce(CASE a.entity_type
	WHEN 'ticket' THEN (SELECT '#' || t.id || ' ' || coalesce(nullif(t.subject, ''), '(no subject)') FROM tickets t WHERE t.id = a.entity_id)
	WHEN 'user' THEN (SELECT coalesce(nullif(x.name, ''), x.email) FROM users x WHERE x.id = a.entity_id)
	WHEN 'issue' THEN (SELECT p.key || '-' || i.number || ' ' || i.title FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = a.entity_id)
	WHEN 'project' THEN (SELECT name FROM projects WHERE id = a.entity_id)
	WHEN 'sprint' THEN (SELECT name FROM sprints WHERE id = a.entity_id)
	WHEN 'page' THEN (SELECT title FROM pages WHERE id = a.entity_id)
	WHEN 'space' THEN (SELECT name FROM spaces WHERE id = a.entity_id)
	WHEN 'drawing' THEN (SELECT title FROM drawings WHERE id = a.entity_id)
	WHEN 'contact' THEN (SELECT name FROM contacts WHERE id = a.entity_id)
	WHEN 'company' THEN (SELECT name FROM companies WHERE id = a.entity_id)
	WHEN 'application' THEN (SELECT coalesce(c.name || ' · ', '') || x.role FROM applications x LEFT JOIN companies c ON c.id = x.company_id WHERE x.id = a.entity_id)
	WHEN 'tag' THEN (SELECT name FROM tags WHERE id = a.entity_id)
	WHEN 'team' THEN (SELECT name FROM teams WHERE id = a.entity_id)
	WHEN 'mailbox' THEN (SELECT email FROM mailboxes WHERE id = a.entity_id)
	WHEN 'saved_view' THEN (SELECT name FROM saved_views WHERE id = a.entity_id)
	WHEN 'sla_policy' THEN (SELECT name FROM sla_policies WHERE id = a.entity_id)
	WHEN 'business_calendar' THEN (SELECT name FROM business_calendars WHERE id = a.entity_id)
	WHEN 'ticket_field' THEN (SELECT label FROM ticket_fields WHERE id = a.entity_id)
	WHEN 'ticket_project' THEN (SELECT name FROM ticket_projects WHERE id = a.entity_id)
	WHEN 'ticket_group' THEN (SELECT p.key || ' / ' || g.name FROM ticket_groups g JOIN ticket_projects p ON p.id = g.project_id WHERE g.id = a.entity_id)
	WHEN 'automation_rule' THEN (SELECT name FROM automation_rules WHERE id = a.entity_id)
	WHEN 'scenario' THEN (SELECT name FROM scenarios WHERE id = a.entity_id)
	WHEN 'reply_template' THEN (SELECT name FROM reply_templates WHERE id = a.entity_id)
	WHEN 'ticket_status' THEN (SELECT name FROM ticket_statuses WHERE id = a.entity_id)
	END, a.data->>'name', a.data->>'title', a.data->>'label', a.data->>'email', a.data->>'key', a.data->>'event', '')`

// Audit lists events newest first, one page at a time.
func (h *Handler) audit(ctx context.Context, f AuditFilter) ([]AuditEvent, error) {
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 50
	}
	rows, err := h.auditRows(ctx, f)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (AuditEvent, error) {
		var e AuditEvent
		err := row.Scan(&e.ID, &e.EntityType, &e.EntityID, &e.Action, &e.Data, &e.IP, &e.At, &e.ActorID, &e.ActorName, &e.EntityLabel)
		return e, err
	})
}

func (h *Handler) auditRows(ctx context.Context, f AuditFilter) (pgx.Rows, error) {
	var types []string
	if len(f.Types) > 0 {
		types = f.Types
	}
	text := ""
	if t := strings.TrimSpace(f.Text); t != "" {
		text = "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(t) + "%"
	}
	return h.DB.Query(ctx, `SELECT * FROM (
		SELECT a.id, a.entity_type, a.entity_id, a.action, a.data, host(a.ip), a.at, a.actor_id,
		  coalesce(nullif(u.name, ''), u.email, ''), `+entityLabel+` AS label
		FROM activity a LEFT JOIN users u ON u.id = a.actor_id
		WHERE ($1::bigint = 0 OR a.actor_id = $1)
		  AND (NOT $2 OR a.actor_id IS NULL)
		  AND ($3::text[] IS NULL OR a.entity_type = ANY($3))
		  AND ($4 = '' OR a.action = $4)
		  AND ($5::timestamptz IS NULL OR a.at >= $5)
		  AND ($6::timestamptz IS NULL OR a.at < $6)
		  AND ($7::bigint = 0 OR a.id < $7)
		  -- Journal pages are private to their writer, admins included.
		  AND (a.entity_type <> 'page' OR a.entity_id NOT IN (SELECT id FROM pages WHERE owner_id IS NOT NULL AND owner_id <> $9))
		) x (id, entity_type, entity_id, action, data, ip, at, actor_id, actor_name, label)
		WHERE $8 = '' OR x.action ILIKE $8 OR x.label ILIKE $8 OR x.data::text ILIKE $8 OR x.actor_name ILIKE $8 OR coalesce(x.ip, '') ILIKE $8
		ORDER BY x.id DESC LIMIT $10`,
		f.ActorID, f.System, types, f.Action, f.From, f.To, f.Before, text, access.User(ctx), f.Limit)
}

// auditFilter reads the query string. Dates are days in ?tz (the browser's).
func auditFilter(q url.Values) AuditFilter {
	f := AuditFilter{Action: q.Get("action"), Text: q.Get("q")}
	switch a := q.Get("actor"); a {
	case "system":
		f.System = true
	default:
		f.ActorID, _ = strconv.ParseInt(a, 10, 64)
	}
	for _, t := range strings.Split(q.Get("area"), ",") {
		if t = strings.TrimSpace(t); t != "" {
			f.Types = append(f.Types, t)
		}
	}
	loc := time.UTC
	if tz := q.Get("tz"); tz != "" {
		if l, err := time.LoadLocation(tz); err == nil {
			loc = l
		}
	}
	day := func(k string, plus int) *time.Time {
		d, err := time.ParseInLocation("2006-01-02", q.Get(k), loc)
		if err != nil {
			return nil
		}
		d = d.AddDate(0, 0, plus)
		return &d
	}
	f.From, f.To = day("from", 0), day("to", 1)
	f.Before, _ = strconv.ParseInt(q.Get("before"), 10, 64)
	f.Limit, _ = strconv.Atoi(q.Get("limit"))
	return f
}

func (h *Handler) admin(w http.ResponseWriter, r *http.Request) bool {
	if h.Viewer != nil {
		if _, admin := h.Viewer(r); !admin {
			httpx.Fail(w, r, errAdminOnly)
			return false
		}
	}
	return true
}

// Audit: GET /api/audit?actor=&area=&action=&from=&to=&tz=&q=&before=&limit=
func (h *Handler) Audit(w http.ResponseWriter, r *http.Request) {
	if !h.admin(w, r) {
		return
	}
	f := auditFilter(r.URL.Query())
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 50
	}
	items, err := h.audit(r.Context(), f)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if items == nil {
		items = []AuditEvent{}
	}
	out := map[string]any{"items": items}
	if len(items) == f.Limit {
		out["next_before"] = items[len(items)-1].ID
	}
	httpx.JSON(w, http.StatusOK, out)
}

// AuditFacets: GET /api/audit/facets: the people, areas and actions in the
// log with counts, for the filters.
func (h *Handler) AuditFacets(w http.ResponseWriter, r *http.Request) {
	if !h.admin(w, r) {
		return
	}
	ctx := r.Context()
	type actor struct {
		ID    int64  `json:"id"`
		Name  string `json:"name"`
		Count int    `json:"count"`
	}
	type action struct {
		Type   string `json:"type"`
		Action string `json:"action"`
		Count  int    `json:"count"`
	}
	rows, err := h.DB.Query(ctx, `SELECT coalesce(a.actor_id, 0), coalesce(nullif(u.name, ''), u.email, ''), count(*)
		FROM activity a LEFT JOIN users u ON u.id = a.actor_id GROUP BY 1, 2 ORDER BY 3 DESC`)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	actors, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (actor, error) {
		var a actor
		return a, row.Scan(&a.ID, &a.Name, &a.Count)
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	rows, err = h.DB.Query(ctx, `SELECT entity_type, action, count(*) FROM activity GROUP BY 1, 2 ORDER BY 1, 3 DESC`)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	actions, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (action, error) {
		var a action
		return a, row.Scan(&a.Type, &a.Action, &a.Count)
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if actors == nil {
		actors = []actor{}
	}
	if actions == nil {
		actions = []action{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"actors": actors, "actions": actions})
}

// AuditExportMax caps one CSV download.
const AuditExportMax = 50000

// AuditExport: GET /api/audit/export: the filtered log as CSV (every page),
// itself recorded.
func (h *Handler) AuditExport(w http.ResponseWriter, r *http.Request) {
	if !h.admin(w, r) {
		return
	}
	q := r.URL.Query()
	f := auditFilter(q)
	f.Before, f.Limit = 0, AuditExportMax
	rows, err := h.auditRows(r.Context(), f)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	defer rows.Close()
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="audit-log-`+time.Now().UTC().Format("2006-01-02")+`.csv"`)
	w.Header().Set("Cache-Control", "no-store")
	n, err := writeAuditCSV(w, rows)
	if err != nil {
		return // headers are gone; the file ends short
	}
	_ = Record(context.WithoutCancel(r.Context()), h.DB, "user", access.User(r.Context()), "audit_exported",
		map[string]any{"rows": n, "filters": q.Encode()})
}

func writeAuditCSV(w io.Writer, rows pgx.Rows) (int, error) {
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"Time (UTC)", "Person", "IP", "Area", "Item ID", "Item", "Action", "Details"})
	n := 0
	for rows.Next() {
		var e AuditEvent
		if err := rows.Scan(&e.ID, &e.EntityType, &e.EntityID, &e.Action, &e.Data, &e.IP, &e.At, &e.ActorID, &e.ActorName, &e.EntityLabel); err != nil {
			return n, err
		}
		who := e.ActorName
		if e.ActorID == nil {
			who = "workdesk (automatic)"
		}
		ip := ""
		if e.IP != nil {
			ip = *e.IP
		}
		rec := []string{e.At.UTC().Format(time.RFC3339), who, ip, e.EntityType, fmt.Sprint(e.EntityID), e.EntityLabel, e.Action, string(e.Data)}
		for i := range rec {
			rec[i] = csvSafe(rec[i])
		}
		if err := cw.Write(rec); err != nil {
			return n, err
		}
		n++
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return n, err
	}
	return n, rows.Err()
}

// csvSafe stops spreadsheets from running a cell as a formula.
func csvSafe(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}
