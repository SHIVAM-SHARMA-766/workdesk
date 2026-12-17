package helpdesk

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// GET /api/reports/{name}: overview | volume | times | sla | agents | backlog.
func (h *Handler) report(w http.ResponseWriter, r *http.Request) {
	f, err := reportFilterFromValues(r.URL.Query())
	if err != nil {
		fail(w, r, err)
		return
	}
	ctx := r.Context()
	var out any
	switch r.PathValue("name") {
	case "overview":
		out, err = h.Svc.OverviewReport(ctx, f)
	case "volume":
		out, err = h.Svc.VolumeReport(ctx, f)
	case "times":
		out, err = h.Svc.TimesReport(ctx, f)
	case "sla":
		out, err = h.Svc.SLAReport(ctx, f)
	case "agents":
		out, err = h.Svc.AgentsReport(ctx, f)
	case "backlog":
		out, err = h.Svc.BacklogReport(ctx, f)
	default:
		err = httpx.ErrNotFound
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// exportMax caps one CSV download.
const exportMax = 50000

// GET /api/tickets/export: the ticket list's filters as CSV (every page).
func (h *Handler) exportTickets(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f := filterFromValues(q)
	loc := locFrom(q)
	name := "tickets-" + time.Now().In(loc).Format("2006-01-02") + ".csv"
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("Cache-Control", "no-store")
	n, err := h.Svc.ExportTickets(r.Context(), f, loc, w)
	if err != nil {
		if n == 0 {
			w.Header().Del("Content-Disposition")
			w.Header().Set("Content-Type", "application/json")
			fail(w, r, err)
		}
		return
	}
	_ = activity.Record(context.WithoutCancel(r.Context()), h.Svc.DB, "user", access.User(r.Context()), "tickets_exported",
		map[string]any{"rows": n, "filters": q.Encode()})
}

// ExportTickets writes the tickets a filter matches as CSV and returns how
// many rows it wrote. Cells that a spreadsheet would run as a formula are
// prefixed with an apostrophe.
func (s *Service) ExportTickets(ctx context.Context, f ListFilter, loc *time.Location, w io.Writer) (int, error) {
	f.Scope, f.Scoped = access.LimitFor(ctx, access.Tickets)
	f.Me = access.User(ctx)
	if err := s.resolveFieldFilters(ctx, &f); err != nil {
		return 0, err
	}
	fields, err := s.Fields(ctx, false)
	if err != nil {
		return 0, err
	}
	args, arg := argList()
	conds := filterSQL(f, arg)
	rows, err := s.DB.Query(ctx, `SELECT t.id, t.subject, t.requester_name, t.requester_email, t.status, t.priority, t.source,
		coalesce(nullif(mb.display_name, ''), mb.email), coalesce(pr.name, ''), coalesce(g.name, ''),
		coalesce(nullif(au.name, ''), au.email, ''),
		coalesce((SELECT string_agg(tg.name, '; ' ORDER BY lower(tg.name)) FROM entity_tags et JOIN tags tg ON tg.id = et.tag_id
		          WHERE et.entity_type = 'ticket' AND et.entity_id = t.id), ''),
		t.fields, t.created_at, t.last_message_at,
		(SELECT min(m.sent_at) FROM messages m WHERE m.ticket_id = t.id AND m.direction = 'out' AND m.kind = ''),
		CASE WHEN t.status IN ('resolved','closed') THEN (SELECT max(l.at) FROM ticket_status_log l WHERE l.ticket_id = t.id AND l.to_status IN ('resolved','closed')) END,
		t.sla_due_at, t.resolution_due, t.due_at, t.response_breached, t.resolution_breached, t.message_count
		FROM tickets t JOIN mailboxes mb ON mb.id = t.mailbox_id
		LEFT JOIN ticket_projects pr ON pr.id = t.project_id LEFT JOIN ticket_groups g ON g.id = t.group_id
		LEFT JOIN users au ON au.id = t.assignee_id
		WHERE `+strings.Join(conds, " AND ")+` ORDER BY t.created_at DESC, t.id DESC LIMIT `+strconv.Itoa(exportMax), *args...)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	cw := csv.NewWriter(w)
	head := []string{"ID", "Subject", "Requester", "Requester email", "Status", "Priority", "Source", "Mailbox", "Client", "Group", "Agent", "Tags"}
	for _, fd := range fields {
		head = append(head, fd.Label)
	}
	head = append(head, "Created", "Last activity", "First reply", "Resolved", "Response due", "Resolution due", "Due by",
		"Response target missed", "Resolution target missed", "Messages")
	n := 0
	ts := func(t *time.Time) string {
		if t == nil {
			return ""
		}
		return t.In(loc).Format("2006-01-02 15:04")
	}
	yes := func(b bool) string {
		if b {
			return "Yes"
		}
		return "No"
	}
	for rows.Next() {
		var (
			id, msgs                                                                int64
			subject, rname, remail, status, prio, src, mbox, proj, grp, agent, tags string
			fj                                                                      []byte
			created, last                                                           time.Time
			first, resolved, due, resDue, dueBy                                     *time.Time
			rb, sb                                                                  bool
		)
		if err := rows.Scan(&id, &subject, &rname, &remail, &status, &prio, &src, &mbox, &proj, &grp, &agent, &tags, &fj, &created, &last,
			&first, &resolved, &due, &resDue, &dueBy, &rb, &sb, &msgs); err != nil {
			return n, err
		}
		if n == 0 {
			if err := cw.Write(head); err != nil {
				return n, err
			}
		}
		vals := map[string]json.RawMessage{}
		_ = json.Unmarshal(fj, &vals)
		rec := []string{strconv.FormatInt(id, 10), subject, rname, remail, status, prio, SourceLabel[src], mbox, proj, grp, agent, tags}
		for _, fd := range fields {
			rec = append(rec, fieldCSV(fd, vals[strconv.FormatInt(fd.ID, 10)]))
		}
		rec = append(rec, ts(&created), ts(&last), ts(first), ts(resolved), ts(due), ts(resDue), ts(dueBy), yes(rb), yes(sb), strconv.FormatInt(msgs, 10))
		for i := range rec {
			rec[i] = csvSafe(rec[i])
		}
		if err := cw.Write(rec); err != nil {
			return n, err
		}
		n++
	}
	if err := rows.Err(); err != nil {
		return n, err
	}
	if n == 0 {
		if err := cw.Write(head); err != nil {
			return n, err
		}
	}
	cw.Flush()
	return n, cw.Error()
}

// fieldCSV turns a stored field value into text: choice ids become labels.
func fieldCSV(fd Field, raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	label := func(id string) string {
		for _, c := range fd.Choices {
			if c.ID == id {
				return c.Label
			}
		}
		return id
	}
	var str string
	if json.Unmarshal(raw, &str) == nil {
		if fd.Kind == "dropdown" {
			return label(str)
		}
		return str
	}
	var list []string
	if json.Unmarshal(raw, &list) == nil {
		for i := range list {
			list[i] = label(list[i])
		}
		return strings.Join(list, "; ")
	}
	var b bool
	if json.Unmarshal(raw, &b) == nil {
		if b {
			return "Yes"
		}
		return "No"
	}
	var num float64
	if json.Unmarshal(raw, &num) == nil {
		return strconv.FormatFloat(num, 'f', -1, 64)
	}
	return fmt.Sprint(string(raw))
}

// csvSafe stops spreadsheets from running a cell as a formula.
func csvSafe(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}
