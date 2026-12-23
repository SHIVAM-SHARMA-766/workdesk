package server

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

type sentMail struct{ to, subject, body string }

type fakeMailer struct {
	mu   sync.Mutex
	sent []sentMail
	fail error
}

func (m *fakeMailer) SendSystem(_ context.Context, to, subject, body string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fail != nil {
		return m.fail
	}
	m.sent = append(m.sent, sentMail{to, subject, body})
	return nil
}

func (m *fakeMailer) last(t *testing.T, to string) sentMail {
	t.Helper()
	for i := 0; i < 50; i++ { // reset mail is sent in the background
		m.mu.Lock()
		for j := len(m.sent) - 1; j >= 0; j-- {
			if m.sent[j].to == to {
				s := m.sent[j]
				m.mu.Unlock()
				return s
			}
		}
		m.mu.Unlock()
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("no mail to %s", to)
	return sentMail{}
}

var linkRe = regexp.MustCompile(`https://desk\.example/(invite|reset)#([A-Za-z0-9_-]+)`)

func token(t *testing.T, body string) string {
	t.Helper()
	m := linkRe.FindStringSubmatch(body)
	if m == nil {
		t.Fatalf("no link in mail: %s", body)
	}
	return m[2]
}

// signIn completes password + TOTP for a fresh client (setting up 2FA if needed).
func signIn(t *testing.T, c *client, email, password string, clock *time.Time, seed *[]byte) {
	t.Helper()
	st, body := c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": password})
	if st != 200 {
		t.Fatalf("login %s: %d %s", email, st, body)
	}
	*clock = clock.Add(30 * time.Second)
	if strings.Contains(string(body), "mfa_setup_required") {
		_, body = c.do("POST", "/api/auth/totp/setup", nil)
		var setup struct{ Secret string }
		json.Unmarshal(body, &setup)
		*seed = decodeB32(t, setup.Secret)
		st, body = c.do("POST", "/api/auth/totp/confirm", map[string]string{"code": code(*seed, *clock)})
		expect(t, st, 200, body, "recovery_codes")
		return
	}
	st, body = c.do("POST", "/api/auth/mfa", map[string]string{"code": code(*seed, *clock)})
	expect(t, st, 200, body, `"ok"`)
}

func TestTeam(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_team")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour,
		Now: func() time.Time { return clock }}
	cfg := &config.Config{Env: "dev", PublicURL: "https://desk.example", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	mailer := &fakeMailer{}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc, Mailer: mailer}))
	defer ts.Close()
	newClient := func(ip string) *client {
		jar, _ := cookiejar.New(nil)
		return &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: ip}
	}

	const ownerEmail, pw = "owner@example.com", "a-long-test-password"
	if _, err := svc.CreateOwner(ctx, ownerEmail, pw); err != nil {
		t.Fatal(err)
	}
	owner := newClient("203.0.113.10")
	var ownerSeed []byte
	signIn(t, owner, ownerEmail, pw, &clock, &ownerSeed)
	st, body := owner.do("GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"role":"owner"`)
	st, body = owner.do("PATCH", "/api/settings", map[string]any{"org_name": "Acme Support"})
	expect(t, st, 200, body, "Acme Support")

	// Invite validation.
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "not-an-email", "name": "X", "role": "agent", "modules": []string{"tickets"}})
	expect(t, st, 400, body, "invalid_email")
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "a@example.com", "name": "A", "role": "agent", "modules": []string{}})
	expect(t, st, 400, body, "no_modules")
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "a@example.com", "name": "A", "role": "owner", "modules": []string{"tickets"}})
	expect(t, st, 400, body, "invalid_role")
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": ownerEmail, "name": "Dup", "role": "agent", "modules": []string{"tickets"}})
	expect(t, st, 409, body, "email_taken")

	// Invite an agent with tickets only; the mail carries a one-time link.
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "Priya@Example.com ", "name": "Priya", "role": "agent", "modules": []string{"tickets", "bogus"}})
	expect(t, st, 201, body, `"mail_sent":true`)
	var inv struct {
		Agent struct {
			ID      int64
			Status  string
			Modules []string
		}
		InviteURL string `json:"invite_url"`
	}
	json.Unmarshal(body, &inv)
	if inv.Agent.Status != "invited" || len(inv.Agent.Modules) != 1 {
		t.Fatalf("invite: %+v", inv.Agent)
	}
	m := mailer.last(t, "priya@example.com")
	if !strings.Contains(m.subject, "Acme Support") || !strings.Contains(m.body, "as an agent") {
		t.Fatalf("invite mail: %+v", m)
	}
	tok := token(t, m.body)

	// Invited people cannot sign in until they accept.
	agent := newClient("203.0.113.11")
	st, body = agent.do("POST", "/api/auth/login", map[string]string{"email": "priya@example.com", "password": pw})
	expect(t, st, 401, body, "invalid_credentials")

	// Resend makes the first link stop working.
	st, body = owner.do("POST", "/api/agents/"+itoa(inv.Agent.ID)+"/resend-invite", nil)
	expect(t, st, 200, body, `"mail_sent":true`)
	st, body = agent.do("POST", "/api/auth/invite/check", map[string]string{"token": tok})
	expect(t, st, 410, body, "link_invalid")
	tok = token(t, mailer.last(t, "priya@example.com").body)
	st, body = agent.do("POST", "/api/auth/invite/check", map[string]string{"token": tok})
	expect(t, st, 200, body, `"org":"Acme Support"`)

	// Accept: weak password refused, then joins and must set up 2FA.
	st, body = agent.do("POST", "/api/auth/invite/accept", map[string]string{"token": tok, "name": "Priya N", "password": "short"})
	expect(t, st, 400, body, "weak_password")
	st, body = agent.do("POST", "/api/auth/invite/accept", map[string]string{"token": tok, "name": "Priya N", "password": pw})
	expect(t, st, 200, body, "mfa_setup_required")
	st, body = agent.do("POST", "/api/auth/invite/accept", map[string]string{"token": tok, "name": "Again", "password": pw})
	expect(t, st, 410, body, "link_invalid")
	st, _ = agent.do("GET", "/api/tags", nil)
	if st != 401 {
		t.Fatalf("pending session reached the API: %d", st)
	}
	clock = clock.Add(30 * time.Second)
	_, body = agent.do("POST", "/api/auth/totp/setup", nil)
	var setup struct{ Secret string }
	json.Unmarshal(body, &setup)
	agentSeed := decodeB32(t, setup.Secret)
	st, body = agent.do("POST", "/api/auth/totp/confirm", map[string]string{"code": code(agentSeed, clock)})
	expect(t, st, 200, body, "recovery_codes")

	st, body = agent.do("GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"modules":["tickets"]`)

	// Module access and admin-only areas are enforced by path.
	st, body = agent.do("GET", "/api/projects", nil)
	expect(t, st, 403, body, "forbidden")
	st, body = agent.do("GET", "/api/kb/spaces", nil)
	expect(t, st, 403, body, "forbidden")
	st, body = agent.do("POST", "/api/mailboxes", map[string]any{})
	expect(t, st, 403, body, "admin_only")
	st, body = agent.do("PATCH", "/api/settings", map[string]any{"org_name": "Hacked"})
	expect(t, st, 403, body, "admin_only")
	st, body = agent.do("POST", "/api/agents", map[string]any{"email": "x@example.com", "name": "X", "role": "admin", "modules": []string{}})
	expect(t, st, 403, body, "admin_only")
	st, body = agent.do("POST", "/api/tags", map[string]string{"name": "made-by-agent"})
	expect(t, st, 201, body, "made-by-agent")
	var tg struct{ ID int64 }
	json.Unmarshal(body, &tg)
	st, body = agent.do("DELETE", "/api/tags/"+itoa(tg.ID), nil)
	expect(t, st, 403, body, "admin_only")
	// Non-admins never see others' sign-ins or settings changes.
	st, body = agent.do("GET", "/api/activity?limit=200", nil)
	expect(t, st, 200, body, `"items"`)
	if strings.Contains(string(body), `"entity_type":"settings"`) || strings.Contains(string(body), `"entity_id":1,"action":"login_ok"`) {
		t.Fatalf("agent sees restricted activity: %s", body)
	}
	if !strings.Contains(string(body), `"action":"joined"`) {
		t.Fatalf("agent should see their own account events: %s", body)
	}
	// Non-admins see teammates, not invite details.
	st, body = agent.do("GET", "/api/agents", nil)
	expect(t, st, 200, body, `"name":"Priya N"`)
	if strings.Contains(string(body), "invite_url") || strings.Contains(string(body), "last_login_at") {
		t.Fatalf("teammate list leaks admin fields: %s", body)
	}

	// Owner widens access: boards now open, settings still closed.
	st, body = owner.do("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "Priya N", "role": "agent", "modules": []string{"tickets", "boards"}})
	expect(t, st, 200, body, `"boards"`)
	st, _ = agent.do("GET", "/api/projects", nil)
	if st == 403 {
		t.Fatalf("boards after grant: %d", st)
	}

	// Viewer is read-only.
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "v@example.com", "name": "Vic", "role": "viewer", "modules": []string{"tickets"}})
	expect(t, st, 201, body, "invited")
	vtok := token(t, mailer.last(t, "v@example.com").body)
	viewer := newClient("203.0.113.12")
	viewer.do("POST", "/api/auth/invite/accept", map[string]string{"token": vtok, "name": "Vic", "password": pw})
	clock = clock.Add(30 * time.Second)
	_, body = viewer.do("POST", "/api/auth/totp/setup", nil)
	json.Unmarshal(body, &setup)
	vseed := decodeB32(t, setup.Secret)
	viewer.do("POST", "/api/auth/totp/confirm", map[string]string{"code": code(vseed, clock)})
	st, _ = viewer.do("GET", "/api/tags", nil)
	if st != 200 {
		t.Fatalf("viewer cannot read tickets: %d", st)
	}
	st, body = viewer.do("POST", "/api/tags", map[string]string{"name": "nope"})
	expect(t, st, 403, body, "read_only")
	st, _ = viewer.do("PATCH", "/api/auth/profile", map[string]string{"name": "Victor"})
	if st != 204 {
		t.Fatalf("viewer profile: %d", st)
	}
	// Viewers clear their own notifications, nobody else's.
	st, body = viewer.do("POST", "/api/notifications/read-all", nil)
	expect(t, st, 204, body, "")
	st, body = viewer.do("POST", "/api/notifications/999999/read", nil)
	expect(t, st, 404, body, "")
	// Email notifications: everyone switches their own; admins can for others.
	st, _ = viewer.do("PATCH", "/api/auth/profile", map[string]any{"notify_email": false})
	if st != 204 {
		t.Fatalf("notify toggle: %d", st)
	}
	st, body = viewer.do("GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"notify_email":false`)
	expect(t, st, 200, body, `"name":"Victor"`) // name kept when only the switch changes
	st, body = owner.do("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "Priya N", "role": "agent", "modules": []string{"tickets", "boards"}, "notify_email": false})
	expect(t, st, 200, body, `"notify_email":false`)
	st, body = owner.do("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "Priya N", "role": "agent", "modules": []string{"tickets", "boards"}})
	expect(t, st, 200, body, `"notify_email":false`) // left out = unchanged

	// Guards: nobody changes themselves or the owner; only the owner makes admins.
	st, body = owner.do("PATCH", "/api/agents/1", map[string]any{"name": "Me", "role": "agent", "modules": []string{"tickets"}})
	expect(t, st, 409, body, "self")
	st, body = owner.do("POST", "/api/agents/1/deactivate", nil)
	expect(t, st, 409, body, "self")
	st, body = owner.do("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "Priya N", "role": "admin", "modules": []string{}})
	expect(t, st, 200, body, `"role":"admin"`)
	// Priya is now an admin: she cannot touch the owner, nor deactivate herself.
	st, body = agent.do("POST", "/api/agents/1/deactivate", nil)
	expect(t, st, 403, body, "owner")
	st, body = agent.do("GET", "/api/agents", nil)
	expect(t, st, 200, body, "invite_expires_at")

	// Deactivating signs them out at once and blocks sign-in.
	st, body = owner.do("POST", "/api/agents/"+itoa(inv.Agent.ID)+"/deactivate", nil)
	expect(t, st, 200, body, `"status":"deactivated"`)
	st, _ = agent.do("GET", "/api/tags", nil)
	if st != 401 {
		t.Fatalf("deactivated session still works: %d", st)
	}
	fresh := newClient("203.0.113.13")
	st, body = fresh.do("POST", "/api/auth/login", map[string]string{"email": "priya@example.com", "password": pw})
	expect(t, st, 401, body, "invalid_credentials")
	st, body = owner.do("POST", "/api/agents/"+itoa(inv.Agent.ID)+"/reactivate", nil)
	expect(t, st, 200, body, `"status":"active"`)

	// Cancel a pending invitation.
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "gone@example.com", "name": "Gone", "role": "agent", "modules": []string{"kb"}})
	expect(t, st, 201, body, "invited")
	json.Unmarshal(body, &inv)
	st, _ = owner.do("DELETE", "/api/agents/"+itoa(inv.Agent.ID), nil)
	if st != 204 {
		t.Fatalf("cancel invite: %d", st)
	}
	st, _ = owner.do("GET", "/api/agents/"+itoa(inv.Agent.ID), nil)
	if st != 404 {
		t.Fatalf("cancelled invite still there: %d", st)
	}

	// Mail failure still creates the invite and hands back the link.
	mailer.fail = errFake
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "nomail@example.com", "name": "N", "role": "agent", "modules": []string{"tickets"}})
	expect(t, st, 201, body, `"mail_sent":false`)
	if !strings.Contains(string(body), "https://desk.example/invite#") {
		t.Fatalf("no fallback link: %s", body)
	}
	mailer.fail = nil

	// Password reset: same answer for unknown and known; link resets once,
	// signs out everywhere, and 2FA stays required.
	anon := newClient("203.0.113.14")
	st, _ = anon.do("POST", "/api/auth/forgot", map[string]string{"email": "nobody@example.com"})
	if st != 204 {
		t.Fatalf("forgot unknown: %d", st)
	}
	st, _ = anon.do("POST", "/api/auth/forgot", map[string]string{"email": "V@example.com"})
	if st != 204 {
		t.Fatalf("forgot known: %d", st)
	}
	rtok := token(t, mailer.last(t, "v@example.com").body)
	st, body = anon.do("POST", "/api/auth/reset/check", map[string]string{"token": rtok})
	expect(t, st, 200, body, "v@example.com")
	const newPw = "another-long-password"
	st, body = anon.do("POST", "/api/auth/reset", map[string]string{"token": rtok, "password": "short"})
	expect(t, st, 400, body, "weak_password")
	st, _ = anon.do("POST", "/api/auth/reset", map[string]string{"token": rtok, "password": newPw})
	if st != 204 {
		t.Fatalf("reset: %d", st)
	}
	st, body = anon.do("POST", "/api/auth/reset", map[string]string{"token": rtok, "password": newPw})
	expect(t, st, 410, body, "link_invalid")
	st, _ = viewer.do("GET", "/api/tags", nil)
	if st != 401 {
		t.Fatalf("reset must sign out everywhere: %d", st)
	}
	st, body = anon.do("POST", "/api/auth/login", map[string]string{"email": "v@example.com", "password": newPw})
	expect(t, st, 200, body, `"mfa_required"`)
	// One reset mail per address every two minutes, five an hour, whichever
	// address asks; the answer never changes and the last link stays valid.
	resets := func() (n int) {
		pool.QueryRow(ctx, `SELECT count(*) FROM user_tokens t JOIN users u ON u.id=t.user_id WHERE u.email='v@example.com' AND t.purpose='reset'`).Scan(&n)
		return n
	}
	age := func(d string) {
		if _, err := pool.Exec(ctx, `UPDATE user_tokens SET created_at = created_at - $1::interval WHERE purpose='reset'`, d); err != nil {
			t.Fatal(err)
		}
	}
	before := resets()
	st, _ = newClient("203.0.113.15").do("POST", "/api/auth/forgot", map[string]string{"email": "v@example.com"})
	if st != 204 || resets() != before {
		t.Fatalf("second reset within two minutes: %d, links %d -> %d", st, before, resets())
	}
	for i := 0; i < 4; i++ {
		age("3 minutes")
		newClient("203.0.113.2"+itoa(int64(i))).do("POST", "/api/auth/forgot", map[string]string{"email": "v@example.com"})
	}
	if resets() != before+4 {
		t.Fatalf("spaced resets: %d -> %d", before, resets())
	}
	age("3 minutes")
	st, _ = newClient("203.0.113.30").do("POST", "/api/auth/forgot", map[string]string{"email": "v@example.com"})
	if st != 204 || resets() != before+4 {
		t.Fatalf("sixth reset in an hour: %d, links %d", st, resets())
	}
	age("1 hour")

	// Reset links expire after an hour.
	anon = newClient("203.0.113.31")
	anon.do("POST", "/api/auth/forgot", map[string]string{"email": "v@example.com"})
	rtok = token(t, mailer.last(t, "v@example.com").body)
	clock = clock.Add(61 * time.Minute)
	st, body = anon.do("POST", "/api/auth/reset/check", map[string]string{"token": rtok})
	expect(t, st, 410, body, "link_invalid")

	// Audit trail.
	var n int
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='user' AND action IN ('invited','joined','deactivated','reactivated','invite_cancelled','password_reset')`).Scan(&n)
	if n < 6 {
		t.Fatalf("audit entries: %d", n)
	}
}

type fakeErr string

func (e fakeErr) Error() string { return string(e) }

const errFake = fakeErr("smtp down")

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }
