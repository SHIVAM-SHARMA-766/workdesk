package server

import (
	"context"
	"crypto/rand"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/webhooks"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Settings → Webhooks is for admins only, in the browser or with an admin's
// token; agents get 403 for reading too.
func TestWebhookRoutes(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_webhooks")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour, Now: func() time.Time { return clock }}
	cfg := &config.Config{Env: "dev", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	wh := &webhooks.Service{DB: pool, Box: box, AllowPrivate: false}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc, Webhooks: wh}))
	defer ts.Close()

	const pw = "a-long-test-password"
	if _, err := svc.CreateOwner(ctx, "owner@example.com", pw); err != nil {
		t.Fatal(err)
	}
	jar, _ := cookiejar.New(nil)
	owner := &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: "203.0.113.60"}
	var seed []byte
	signIn(t, owner, "owner@example.com", pw, &clock, &seed)

	st, body := owner.do("GET", "/api/webhooks/events", nil)
	expect(t, st, 200, body, `"ticket.created"`)
	st, body = owner.do("POST", "/api/webhooks", map[string]any{"name": "CI", "url": "http://hooks.example/x", "events": []string{"ticket.created"}})
	expect(t, st, 400, body, "https://")
	st, body = owner.do("POST", "/api/webhooks", map[string]any{"name": "CI", "url": "https://hooks.example/x", "events": []string{"ticket.created"},
		"headers": []map[string]string{{"name": "Authorization", "value": "Bearer abc"}}})
	expect(t, st, 201, body, `"secret":"whsec_`)
	if strings.Contains(string(body), "Bearer abc") {
		t.Fatal("header value sent back")
	}
	st, body = owner.do("GET", "/api/webhooks", nil)
	expect(t, st, 200, body, `"name":"Authorization"`)
	if strings.Contains(string(body), "Bearer abc") || strings.Contains(string(body), "whsec_") {
		t.Fatal("list shows a secret")
	}

	var agentID int64
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules, status) VALUES ('a@x.io','x','Asha','agent','{tickets}','active') RETURNING id`).Scan(&agentID)
	_, agentTok, err := svc.CreateToken(ctx, &auth.Session{UserID: agentID, User: auth.User{ID: agentID, Role: "agent"}}, auth.TokenInput{Name: "a", Write: true, Expires: 7})
	if err != nil {
		t.Fatal(err)
	}
	ownerID := int64(0)
	pool.QueryRow(ctx, `SELECT id FROM users WHERE email='owner@example.com'`).Scan(&ownerID)
	_, ownerTok, err := svc.CreateToken(ctx, &auth.Session{UserID: ownerID, User: auth.User{ID: ownerID, Role: "owner"}}, auth.TokenInput{Name: "o", Write: true, Expires: 7})
	if err != nil {
		t.Fatal(err)
	}
	bearer := func(tok, method, path string) int {
		req, _ := http.NewRequest(method, ts.URL+path, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("X-Forwarded-For", "198.51.100.8")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		return resp.StatusCode
	}
	if st := bearer(agentTok, "GET", "/api/webhooks"); st != 403 {
		t.Fatalf("agent reads webhooks: %d", st)
	}
	if st := bearer(agentTok, "GET", "/api/webhooks/1/secret"); st != 403 {
		t.Fatalf("agent reads a secret: %d", st)
	}
	if st := bearer(ownerTok, "GET", "/api/webhooks"); st != 200 {
		t.Fatalf("admin token: %d", st)
	}
	if st := bearer(ownerTok, "GET", "/api/webhooks/999"); st != 404 {
		t.Fatalf("missing webhook: %d", st)
	}
}
