package activity

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestAudit(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "activity_audit")
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	asha := one(`INSERT INTO users (email, password_hash, name, role) VALUES ('asha@acme.io', 'x', 'Asha', 'admin') RETURNING id`)
	ben := one(`INSERT INTO users (email, password_hash, name, role) VALUES ('ben@acme.io', 'x', 'Ben', 'agent') RETURNING id`)
	mb := one(`INSERT INTO mailboxes (email, username, password_enc) VALUES ('support@acme.io', 'support@acme.io', '\x00') RETURNING id`)
	tk := one(`INSERT INTO tickets (mailbox_id, subject) VALUES ($1, 'Printer jam') RETURNING id`, mb)
	rule := one(`INSERT INTO automation_rules (name) VALUES ('Urgent to L2') RETURNING id`)
	space := one(`INSERT INTO spaces (key, name) VALUES ('notes-t', 'Notes') RETURNING id`)
	diary := one(`INSERT INTO pages (space_id, title, owner_id) VALUES ($1, 'Ben private day', $2) RETURNING id`, space, ben)
	as := func(id int64) context.Context { return access.WithUser(ctx, id) }
	rec := func(c context.Context, typ string, id int64, action string, data map[string]any) {
		t.Helper()
		if err := Record(c, pool, typ, id, action, data); err != nil {
			t.Fatal(err)
		}
	}
	rec(as(ben), "ticket", tk, "updated", map[string]any{"status": "pending"})
	rec(as(asha), "automation_rule", rule, "created", map[string]any{"name": "Urgent to L2"})
	rec(ctx, "ticket", tk, "automation_applied", map[string]any{"rule": "Urgent to L2"})
	rec(as(asha), "automation_rule", 999, "deleted", map[string]any{"name": "Old rule"})
	rec(as(ben), "page", diary, "created", map[string]any{"title": "Ben private day"})
	rec(as(asha), "settings", 0, "updated", map[string]any{"key": "=cmd|' /C calc'!A0"})
	if _, err := pool.Exec(ctx, `UPDATE activity SET ip='203.0.113.9' WHERE action='deleted'`); err != nil {
		t.Fatal(err)
	}

	admin := true
	h := &Handler{DB: pool, Viewer: func(*http.Request) (int64, bool) { return asha, admin }}
	call := func(f http.HandlerFunc, query string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		f(w, httptest.NewRequest("GET", "/api/audit?"+query, nil).WithContext(as(asha)))
		return w
	}
	list := func(query string) (items []AuditEvent, next int64) {
		t.Helper()
		w := call(h.Audit, query)
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", query, w.Code, w.Body)
		}
		var out struct {
			Items []AuditEvent `json:"items"`
			Next  int64        `json:"next_before"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out.Items, out.Next
	}
	labels := func(items []AuditEvent) string {
		var s []string
		for _, e := range items {
			s = append(s, e.Action+":"+e.EntityLabel)
		}
		return strings.Join(s, ",")
	}

	// Everything, newest first, items named; Ben's journal page is not shown
	// (private to him, admins included); a deleted rule keeps its name.
	all, _ := list("")
	if got := labels(all); got != "updated:=cmd|' /C calc'!A0,deleted:Old rule,automation_applied:#"+itoa(tk)+" Printer jam,created:Urgent to L2,updated:#"+itoa(tk)+" Printer jam" {
		t.Fatalf("all: %s", got)
	}
	if items, _ := list("actor=" + itoa(ben)); labels(items) != "updated:#"+itoa(tk)+" Printer jam" {
		t.Fatalf("ben: %s", labels(items))
	}
	if items, _ := list("actor=system"); len(items) != 1 || items[0].Action != "automation_applied" || items[0].ActorID != nil {
		t.Fatalf("system: %s", labels(items))
	}
	if items, _ := list("area=automation_rule,settings&action=deleted"); labels(items) != "deleted:Old rule" {
		t.Fatalf("area+action: %s", labels(items))
	}
	if items, _ := list("q=printer"); len(items) != 2 {
		t.Fatalf("text on item: %s", labels(items))
	}
	if items, _ := list("q=203.0.113"); labels(items) != "deleted:Old rule" || *items[0].IP != "203.0.113.9" {
		t.Fatalf("text on ip: %s", labels(items))
	}
	if items, _ := list("q=50%25"); len(items) != 0 {
		t.Fatalf("%% is literal: %s", labels(items))
	}
	if items, _ := list("from=2000-01-01&to=2000-01-02"); len(items) != 0 {
		t.Fatalf("old range: %s", labels(items))
	}
	if items, _ := list("from=2000-01-01&tz=Asia/Kolkata"); len(items) != 5 {
		t.Fatalf("open range: %s", labels(items))
	}
	// Pages: the cursor goes on from the last id.
	page1, next := list("limit=2")
	page2, next2 := list("limit=2&before=" + itoa(next))
	page3, next3 := list("limit=2&before=" + itoa(next2))
	if len(page1) != 2 || len(page2) != 2 || len(page3) != 1 || next3 != 0 || page2[0].ID >= page1[1].ID {
		t.Fatalf("paging %d %d %d next %d", len(page1), len(page2), len(page3), next3)
	}

	// Facets count the people (0 = automatic) and actions.
	w := call(h.AuditFacets, "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"name":"Asha","count":3`) || !strings.Contains(w.Body.String(), `{"id":0,"name":"","count":1}`) {
		t.Fatalf("facets %s", w.Body)
	}

	// CSV: every row, formulas defused, and the export itself recorded.
	w = call(h.AuditExport, "area=settings,automation_rule")
	r, err := csv.NewReader(w.Body).ReadAll()
	if err != nil || len(r) != 4 || r[0][1] != "Person" || r[1][5] != "'=cmd|' /C calc'!A0" || r[2][2] != "203.0.113.9" {
		t.Fatalf("csv %v %v", r, err)
	}
	if items, _ := list("action=audit_exported"); len(items) != 1 || items[0].ActorName != "Asha" || !strings.Contains(string(items[0].Data), `"rows":3`) {
		t.Fatalf("export not recorded: %s", labels(items))
	}

	// Not for agents.
	admin = false
	for _, f := range []http.HandlerFunc{h.Audit, h.AuditFacets, h.AuditExport} {
		if w := call(f, ""); w.Code != http.StatusForbidden {
			t.Fatalf("agent got %d", w.Code)
		}
	}
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }
