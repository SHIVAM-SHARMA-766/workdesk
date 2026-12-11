package helpdesk

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// viewUser is who callView acts as (saved views belong to one person).
var viewUser int64

// callView runs a saved-views handler as viewUser and decodes its JSON answer.
func callView(t *testing.T, h *Handler, method, path string, id int64, body any, out any) int {
	t.Helper()
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
	req = req.WithContext(access.WithUser(req.Context(), viewUser))
	if id > 0 {
		req.SetPathValue("id", strconv.FormatInt(id, 10))
	}
	rec := httptest.NewRecorder()
	switch method {
	case "GET":
		if id > 0 {
			h.getSavedView(rec, req)
		} else {
			h.listViews(rec, req)
		}
	case "POST":
		h.createView(rec, req)
	case "PATCH":
		h.updateView(rec, req)
	case "DELETE":
		h.deleteView(rec, req)
	}
	if out != nil {
		_ = json.Unmarshal(rec.Body.Bytes(), out)
	}
	return rec.Code
}

func TestSharedViews(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_shared_views")
	svc := &Service{DB: pool}
	h := &Handler{Svc: svc}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	user := func(email, role string) int64 {
		return one(`INSERT INTO users (email, password_hash, name, role, modules) VALUES ($1, 'x', $1, $2, '{tickets}') RETURNING id`, email, role)
	}
	admin := user("admin@acme.io", "admin")
	asha := user("asha@acme.io", "agent")
	ben := user("ben@acme.io", "agent")
	vik := user("vik@acme.io", "viewer")
	l1 := one(`INSERT INTO teams (name) VALUES ('L1') RETURNING id`)
	l2 := one(`INSERT INTO teams (name) VALUES ('L2') RETURNING id`)
	pool.Exec(ctx, `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2), ($1, $3)`, l1, asha, vik)
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc) VALUES ('s@acme.io', 's@acme.io', 'S', '\x00') RETURNING id`)
	for _, who := range []int64{asha, ben, ben} {
		one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, assignee_id) VALUES ($1, 'x', 'c@c.io', '', 'open', $2) RETURNING id`, mb, who)
	}
	mineParams := map[string]string{"view": "all", "assignee": "me"}
	list := func(as int64) []SavedView {
		t.Helper()
		viewUser = as
		var out struct{ Items []SavedView }
		if code := callView(t, h, "GET", "/api/saved-views", 0, nil, &out); code != 200 {
			t.Fatalf("list %d", code)
		}
		return out.Items
	}

	// Agents share with their own teams only; everyone is for admins.
	viewUser = asha
	if code := callView(t, h, "POST", "/api/saved-views", 0, map[string]any{"name": "Mine", "params": mineParams, "visibility": "everyone"}, nil); code != 403 {
		t.Fatalf("agent shared with everyone: %d", code)
	}
	if code := callView(t, h, "POST", "/api/saved-views", 0, map[string]any{"name": "Mine", "params": mineParams, "visibility": "teams", "team_ids": []int64{l2}}, nil); code != 400 {
		t.Fatalf("agent shared with a team they are not in: %d", code)
	}
	if code := callView(t, h, "POST", "/api/saved-views", 0, map[string]any{"name": "Mine", "params": mineParams, "visibility": "teams"}, nil); code != 400 {
		t.Fatalf("teams without a team: %d", code)
	}
	var team SavedView
	if code := callView(t, h, "POST", "/api/saved-views", 0, map[string]any{"name": "My open work", "params": mineParams, "visibility": "teams", "team_ids": []int64{l1, l1}}, &team); code != 201 ||
		team.Visibility != "teams" || len(team.TeamIDs) != 1 || !team.Mine || !team.CanEdit || team.Count != 1 {
		t.Fatalf("team view %d %+v", code, team)
	}

	// Vik (L1, viewer) sees it, counted for Vik, not editable; Ben does not.
	if got := list(vik); len(got) != 1 || got[0].Mine || got[0].CanEdit || got[0].Count != 0 || got[0].OwnerName != "asha@acme.io" {
		t.Fatalf("vik sees %+v", got)
	}
	if code := callView(t, h, "PATCH", "/api/saved-views/x", team.ID, map[string]any{"name": "Hijack"}, nil); code != 403 {
		t.Fatalf("vik renamed it: %d", code)
	}
	if got := list(ben); len(got) != 0 {
		t.Fatalf("ben sees %+v", got)
	}
	viewUser = ben
	if code := callView(t, h, "GET", "/api/saved-views/x", team.ID, nil, nil); code != 404 {
		t.Fatalf("ben opened it: %d", code)
	}

	// An admin's view for everyone: Ben counts his own two, cannot delete it.
	viewUser = admin
	var all SavedView
	if code := callView(t, h, "POST", "/api/saved-views", 0, map[string]any{"name": "Assigned to me (team)", "params": mineParams, "visibility": "everyone"}, &all); code != 201 {
		t.Fatalf("admin share %d", code)
	}
	got := list(ben)
	if len(got) != 1 || got[0].ID != all.ID || got[0].Count != 2 || got[0].CanEdit {
		t.Fatalf("ben sees %+v", got)
	}
	if code := callView(t, h, "DELETE", "/api/saved-views/x", all.ID, nil, nil); code != 403 {
		t.Fatalf("ben deleted it: %d", code)
	}
	// Mine first (in my order), then shared by name.
	viewUser = asha
	var own SavedView
	callView(t, h, "POST", "/api/saved-views", 0, map[string]any{"name": "Zed private", "params": map[string]string{"view": "all"}}, &own)
	if got := list(asha); len(got) != 3 || got[0].ID != team.ID || got[1].ID != own.ID || got[2].ID != all.ID {
		t.Fatalf("asha order %+v", got)
	}

	// Taking it back to "only me" hides it from Vik and is logged.
	viewUser = asha
	if code := callView(t, h, "PATCH", "/api/saved-views/x", team.ID, map[string]any{"visibility": "me"}, &team); code != 200 || team.Visibility != "me" || len(team.TeamIDs) != 0 {
		t.Fatalf("unshare %d %+v", code, team)
	}
	if got := list(vik); len(got) != 1 || got[0].ID != all.ID {
		t.Fatalf("vik after unshare %+v", got)
	}
	var n int
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='saved_view' AND action IN ('shared','unshared')`).Scan(&n)
	if n != 3 {
		t.Fatalf("activity %d", n)
	}
	// An admin may manage a view shared by someone else, but not a private one.
	viewUser = admin
	if code := callView(t, h, "PATCH", "/api/saved-views/x", all.ID, map[string]any{"name": "Assigned to me"}, nil); code != 200 {
		t.Fatalf("admin edit %d", code)
	}
	if code := callView(t, h, "GET", "/api/saved-views/x", own.ID, nil, nil); code != 404 {
		t.Fatalf("admin opened a private view: %d", code)
	}
}
