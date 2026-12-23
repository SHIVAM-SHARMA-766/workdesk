package server

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// API tokens act as their owner: read-only unless made to write, never able
// to manage sign-in or tokens, refused once expired, revoked or deactivated,
// held to IP restrictions and a rate limit, and named in the audit log.
func TestAPITokens(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_tokens")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour, Now: func() time.Time { return clock }}
	cfg := &config.Config{Env: "dev", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc}))
	defer ts.Close()

	const pw = "a-long-test-password"
	if _, err := svc.CreateOwner(ctx, "owner@example.com", pw); err != nil {
		t.Fatal(err)
	}
	jar, _ := cookiejar.New(nil)
	owner := &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: "203.0.113.50"}
	var seed []byte
	signIn(t, owner, "owner@example.com", pw, &clock, &seed)

	// with sends a token the way a script would: no cookie, no X-Workdesk.
	with := func(token, method, path string, body any) (int, []byte) {
		t.Helper()
		var r io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			r = strings.NewReader(string(b))
		}
		req, _ := http.NewRequest(method, ts.URL+path, r)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Forwarded-For", "198.51.100.7")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, out
	}
	type made struct {
		Token struct {
			ID     int64
			Prefix string
			Write  bool
		}
		Secret string
	}
	create := func(in map[string]any) made {
		t.Helper()
		st, body := owner.do("POST", "/api/auth/tokens", in)
		expect(t, st, 201, body, `"secret":"wd_`)
		var m made
		json.Unmarshal(body, &m)
		return m
	}

	// Checked on the way in.
	for _, bad := range []map[string]any{{"name": " ", "expires_days": 30}, {"name": strings.Repeat("x", 61), "expires_days": 30}, {"name": "x", "expires_days": 12}} {
		st, body := owner.do("POST", "/api/auth/tokens", bad)
		expect(t, st, 400, body, "invalid_")
	}
	reader := create(map[string]any{"name": "  Grafana   board ", "expires_days": 30})
	writer := create(map[string]any{"name": "Sync script", "write": true, "expires_days": 0})
	if reader.Token.Write || !writer.Token.Write || !strings.HasPrefix(reader.Secret, reader.Token.Prefix) || len(reader.Token.Prefix) != 10 {
		t.Fatalf("made: %+v %+v", reader, writer)
	}
	var stored string
	pool.QueryRow(ctx, `SELECT encode(token_hash, 'hex') FROM api_tokens WHERE id=$1`, reader.Token.ID).Scan(&stored)
	if strings.Contains(stored, reader.Secret) || len(stored) != 64 {
		t.Fatal("the secret is stored as it is")
	}

	// Read and write as the owner, without the browser's CSRF header.
	st, body := with(reader.Secret, "GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"owner@example.com"`)
	st, body = with(reader.Secret, "POST", "/api/tags", map[string]string{"name": "urgent"})
	expect(t, st, 403, body, "read_only_token")
	st, body = with(writer.Secret, "POST", "/api/tags", map[string]string{"name": "urgent"})
	expect(t, st, 201, body, "urgent")
	st, body = with(reader.Secret, "GET", "/api/tags", nil)
	expect(t, st, 200, body, "urgent")
	st, body = owner.do("GET", "/api/audit?q=urgent", nil)
	expect(t, st, 200, body, `"via":"API token “Sync script”"`)

	// Not for sign-in, sessions or tokens, even when it can write.
	for _, p := range [][2]string{{"GET", "/api/auth/tokens"}, {"POST", "/api/auth/tokens"}, {"GET", "/api/auth/devices"}, {"POST", "/api/auth/logout-all"}} {
		st, body = with(writer.Secret, p[0], p[1], map[string]any{"name": "x", "expires_days": 0})
		expect(t, st, 403, body, "not_with_token")
	}

	// A wrong token never falls back to the cookie.
	req, _ := http.NewRequest("GET", ts.URL+"/api/tags", nil)
	for _, c := range jar.Cookies(req.URL) {
		req.AddCookie(c)
	}
	req.Header.Set("Authorization", "Bearer wd_nope")
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != 401 || !strings.Contains(resp.Header.Get("WWW-Authenticate"), "Bearer") {
		t.Fatalf("wrong token with a cookie: %d", resp.StatusCode)
	}
	resp.Body.Close()
	st, body = with("Basic abc", "GET", "/api/tags", nil)
	expect(t, st, 401, body, "invalid_token")

	// Last use is shown to the owner.
	st, body = owner.do("GET", "/api/auth/tokens", nil)
	expect(t, st, 200, body, `"last_used_ip":"198.51.100.7"`)

	// An agent's token is an agent; a viewer's only reads.
	var agentID, viewerID int64
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules, status) VALUES ('a@x.io','x','Asha','agent','{tickets}','active') RETURNING id`).Scan(&agentID)
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules, status) VALUES ('v@x.io','x','Vic','viewer','{tickets}','active') RETURNING id`).Scan(&viewerID)
	_, agentSecret, err := svc.CreateToken(ctx, &auth.Session{UserID: agentID, User: auth.User{ID: agentID, Role: "agent"}}, auth.TokenInput{Name: "Asha's", Write: true, Expires: 7})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.CreateToken(ctx, &auth.Session{UserID: viewerID, User: auth.User{ID: viewerID, Role: "viewer"}}, auth.TokenInput{Name: "v", Write: true, Expires: 7}); err == nil {
		t.Fatal("a viewer made a token that writes")
	}
	st, body = with(agentSecret, "POST", "/api/agents", map[string]any{"email": "z@x.io", "name": "Z", "role": "agent", "modules": []string{"tickets"}})
	expect(t, st, 403, body, "")
	st, body = owner.do("GET", "/api/auth/tokens?all=1", nil)
	expect(t, st, 200, body, `"owner":"Asha"`)

	// A token never gets a way in that outlives it, nor a copy of everything.
	st, body = with(writer.Secret, "POST", "/api/agents", map[string]any{"email": "new@x.io", "name": "New", "role": "agent", "modules": []string{"tickets"}})
	expect(t, st, 201, body, `"invite_url":""`)
	st, body = with(reader.Secret, "GET", "/api/data-exports", nil)
	expect(t, st, 403, body, "not_with_token")

	// Changing someone without sending scopes keeps their clients.
	var client int64
	pool.QueryRow(ctx, `INSERT INTO ticket_projects (key, name) VALUES ('ACME', 'Acme') RETURNING id`).Scan(&client)
	path := "/api/agents/" + itoa(agentID)
	st, body = with(writer.Secret, "PATCH", path, map[string]any{"name": "Asha", "role": "agent", "modules": []string{"tickets"}, "scopes": map[string][]int64{"tickets": {client}}})
	expect(t, st, 200, body, `"scopes":{"tickets":[`+itoa(client)+`]}`)
	st, body = with(writer.Secret, "PATCH", path, map[string]any{"name": "Asha R", "role": "agent", "modules": []string{"tickets"}})
	expect(t, st, 200, body, `"scopes":{"tickets":[`+itoa(client)+`]}`)
	st, body = with(writer.Secret, "PATCH", path, map[string]any{"name": "Asha R", "role": "agent", "modules": []string{"tickets"}, "scopes": map[string][]int64{}})
	expect(t, st, 200, body, `"scopes":{}`)

	// Expired, deactivated, revoked: refused.
	clock = clock.Add(8 * 24 * time.Hour)
	st, body = with(agentSecret, "GET", "/api/tags", nil)
	expect(t, st, 401, body, "invalid_token")
	pool.Exec(ctx, `UPDATE users SET status='deactivated' WHERE id=$1`, agentID)
	if st, _ = with(agentSecret, "GET", "/api/tags", nil); st != 401 {
		t.Fatalf("deactivated: %d", st)
	}
	signIn(t, owner, "owner@example.com", pw, &clock, &seed) // the browser session went idle meanwhile
	st, body = owner.do("DELETE", "/api/auth/tokens/"+itoa(reader.Token.ID), nil)
	expect(t, st, 204, body, "")
	st, body = with(reader.Secret, "GET", "/api/tags", nil)
	expect(t, st, 401, body, "invalid_token")
	st, body = owner.do("DELETE", "/api/auth/tokens/"+itoa(reader.Token.ID), nil)
	expect(t, st, 404, body, "")
	st, body = owner.do("GET", "/api/audit", nil)
	expect(t, st, 200, body, "api_token_revoked")

	// IP restrictions hold tokens too.
	pool.Exec(ctx, `INSERT INTO ip_networks (network) VALUES ('203.0.113.0/24'); INSERT INTO app_settings (key, value) VALUES ('ip_access_on', 'true')`)
	st, body = with(writer.Secret, "GET", "/api/tags", nil)
	expect(t, st, 403, body, "ip_blocked")
	pool.Exec(ctx, `DELETE FROM app_settings WHERE key='ip_access_on'`)

	// A rate limit per token.
	limited := 0
	for i := 0; i < 310; i++ {
		if st, _ := with(writer.Secret, "GET", "/api/auth/me", nil); st == 429 {
			limited++
		}
	}
	if limited < 9 {
		t.Fatalf("rate limit: %d refused", limited)
	}
}
