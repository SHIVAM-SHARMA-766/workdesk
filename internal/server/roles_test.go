package server

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/boards"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// An owner makes a role, gives it to someone, and the API follows it: work
// the role leaves out is refused, settings it adds are open, and nothing lets
// the person near people, roles or mailboxes.
func TestCustomRoles(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_roles")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour, Now: func() time.Time { return clock }}
	hd := &helpdesk.Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()},
		SMTP: func(context.Context, *helpdesk.Mailbox, string, string, []string, []byte) error { return nil }}
	bd := &boards.Service{DB: pool, Tickets: hd}
	cfg := &config.Config{Env: "dev", PublicURL: "https://desk.example", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	mailer := &fakeMailer{}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc, Helpdesk: hd, Boards: bd, Mailer: mailer}))
	defer ts.Close()
	newClient := func(ip string) *client {
		jar, _ := cookiejar.New(nil)
		return &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: ip}
	}
	pw := "app-password"
	mb, err := hd.CreateMailbox(ctx, helpdesk.MailboxInput{Email: "acme@example.com", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	tk, err := hd.Compose(ctx, helpdesk.ComposeInput{MailboxID: mb.ID, To: []string{"x@acme.io"}, Subject: "Zebra", Body: "hi"})
	if err != nil {
		t.Fatal(err)
	}

	const ownerPw = "a-long-test-password"
	svc.CreateOwner(ctx, "owner@example.com", ownerPw)
	owner := newClient("203.0.113.50")
	var ownerSeed []byte
	signIn(t, owner, "owner@example.com", ownerPw, &clock, &ownerSeed)

	// Validation.
	bad := func(want int, code string, in map[string]any) {
		t.Helper()
		st, body := owner.do("POST", "/api/roles", in)
		expect(t, st, want, body, code)
	}
	bad(400, "invalid_name", map[string]any{"name": "  ", "base": "agent"})
	bad(409, "name_taken", map[string]any{"name": "Admin", "base": "agent"})
	bad(400, "invalid_base", map[string]any{"name": "X", "base": "admin"})
	bad(400, "invalid_permission", map[string]any{"name": "X", "base": "agent", "permissions": []string{"manage_agents"}})

	type role struct {
		ID          int64
		Name, Base  string
		Permissions []string
		People      []struct{ ID int64 }
	}
	var r role
	st, body := owner.do("POST", "/api/roles", map[string]any{"name": "Rule  keeper", "base": "agent", "permissions": []string{"manage_rules", "merge", "manage_scenarios"}})
	expect(t, st, 201, body, `"Rule keeper"`)
	json.Unmarshal(body, &r)
	rolePath := "/api/roles/" + itoa(r.ID)
	bad(409, "name_taken", map[string]any{"name": "rule KEEPER", "base": "agent"})

	// Invite someone with it: the base role and the name come from the role.
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "k@example.com", "name": "Kim", "role_id": 9999, "modules": []string{"tickets"}})
	expect(t, st, 400, body, "invalid_role")
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "k@example.com", "name": "Kim", "role_id": r.ID, "modules": []string{"tickets", "boards"}})
	expect(t, st, 201, body, `"role_name":"Rule keeper"`)
	var inv struct {
		Agent struct {
			ID   int64
			Role string
		}
	}
	json.Unmarshal(body, &inv)
	mail := mailer.last(t, "k@example.com").body
	if inv.Agent.Role != "agent" || !strings.Contains(mail, "as “Rule keeper”") {
		t.Fatalf("invite: %+v %s", inv, mail)
	}
	kim := newClient("203.0.113.51")
	st, body = kim.do("POST", "/api/auth/invite/accept", map[string]string{"token": token(t, mail), "name": "Kim", "password": ownerPw})
	expect(t, st, 200, body, "")
	var seed []byte
	signIn(t, kim, "k@example.com", ownerPw, &clock, &seed)
	st, body = kim.do("GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"permissions":["merge","manage_scenarios","manage_rules"]`)

	ticket := "/api/tickets/" + itoa(tk)
	refused := func(method, path string, in any, code string) {
		t.Helper()
		st, body := kim.do(method, path, in)
		expect(t, st, 403, body, code)
	}
	refused("POST", ticket+"/reply", map[string]any{"body": "x"}, "not_allowed")
	refused("POST", "/api/tickets", map[string]any{"to": []string{"a@b.co"}}, "not_allowed")
	refused("POST", "/api/tickets/trash", map[string]any{"ids": []int64{tk}}, "not_allowed")
	refused("GET", "/api/tickets/export", nil, "not_allowed")
	refused("GET", "/api/reports/overview", nil, "not_allowed")
	refused("POST", "/api/sla-policies", map[string]any{}, "not_allowed")
	refused("POST", "/api/projects", map[string]any{"key": "ABC", "name": "Board"}, "not_allowed")
	// Never open to a role.
	refused("POST", "/api/mailboxes", map[string]any{}, "admin_only")
	refused("PATCH", "/api/settings", map[string]any{"org_name": "Mine"}, "admin_only")
	refused("PATCH", rolePath, map[string]any{"name": "Rule keeper", "base": "agent", "permissions": []string{"purge_tickets"}}, "admin_only")
	refused("GET", "/api/roles", nil, "admin_only")
	refused("POST", "/api/teams", map[string]any{"name": "T"}, "admin_only")
	refused("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "Kim", "role": "admin"}, "admin_only")
	// A signed id is not a way round the checks.
	st, body = kim.do("DELETE", "/api/projects/+1", nil)
	expect(t, st, 404, body, "")

	// What it adds, and what stays open.
	st, body = kim.do("POST", ticket+"/notes", map[string]any{"body": "looking"})
	if st >= 300 {
		t.Fatalf("note: %d %s", st, body)
	}
	rule := map[string]any{"name": "R", "enabled": true, "trigger": "email",
		"conditions": []map[string]any{{"field": "subject", "op": "contains", "value": "zz"}}, "actions": []map[string]any{{"type": "set_priority", "value": "high"}}}
	st, body = kim.do("POST", "/api/automation-rules", rule)
	if st >= 300 {
		t.Fatalf("rule: %d %s", st, body)
	}
	st, body = kim.do("POST", "/api/scenarios", map[string]any{"name": "Shared", "shared": true, "actions": []map[string]any{{"type": "set_priority", "value": "high"}}})
	expect(t, st, 201, body, `"shared":true`)
	// Managing scenarios does not make someone an admin of shared views.
	st, body = kim.do("POST", "/api/saved-views", map[string]any{"name": "V", "params": map[string]string{"view": "all"}, "visibility": "everyone"})
	expect(t, st, 403, body, "admin_only")

	// Limited to some clients: settings that reach every client close.
	st, body = owner.do("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "Kim", "role_id": r.ID, "modules": []string{"tickets"}, "scopes": map[string]any{"tickets": []int64{*mb.ProjectID}}})
	expect(t, st, 200, body, `"role_name":"Rule keeper"`)
	refused("POST", "/api/automation-rules", rule, "not_allowed")
	st, body = kim.do("POST", "/api/scenarios", map[string]any{"name": "Shared 2", "shared": true, "actions": []map[string]any{{"type": "set_priority", "value": "high"}}})
	expect(t, st, 403, body, "")
	st, body = owner.do("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "Kim", "role_id": r.ID, "modules": []string{"tickets"}})
	expect(t, st, 200, body, "")

	// Changing the role reaches the signed-in person at once; a viewer base
	// keeps only read permissions and moves its people along.
	st, body = owner.do("PATCH", rolePath, map[string]any{"name": "Reporter", "base": "viewer", "permissions": []string{"reports", "manage_rules"}})
	expect(t, st, 200, body, `"permissions":["reports"]`)
	st, body = kim.do("GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"role":"viewer"`)
	refused("POST", ticket+"/notes", map[string]any{"body": "x"}, "read_only")
	refused("GET", "/api/tickets/export", nil, "not_allowed")
	st, body = kim.do("GET", "/api/reports/overview?range=30d", nil)
	if st == 403 {
		t.Fatalf("reports: %d %s", st, body)
	}

	// In use: not deletable. After moving Kim to Agent it is.
	st, body = owner.do("DELETE", rolePath, nil)
	expect(t, st, 409, body, "in_use")
	st, body = owner.do("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "Kim", "role": "agent", "modules": []string{"tickets"}})
	expect(t, st, 200, body, `"role_id":null`)
	st, body = kim.do("POST", "/api/tickets/trash", map[string]any{"ids": []int64{tk}})
	expect(t, st, 200, body, `"changed":1`)
	refused("POST", "/api/tickets/purge", map[string]any{"ids": []int64{tk}}, "admin_only")
	st, body = owner.do("DELETE", rolePath, nil)
	expect(t, st, 204, body, "")
	st, body = owner.do("GET", rolePath, nil)
	expect(t, st, 404, body, "")
	st, body = owner.do("GET", "/api/audit?area=role", nil)
	expect(t, st, 200, body, "Reporter")
}
