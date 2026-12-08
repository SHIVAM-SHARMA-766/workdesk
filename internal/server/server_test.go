package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/db"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
)

// Integration test against a real Postgres. Run `make test` (starts the dev DB),
// or set WORKDESK_TEST_DATABASE_URL yourself.
func TestAuthFlow(t *testing.T) {
	url := os.Getenv("WORKDESK_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("WORKDESK_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}

	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour,
		Now: func() time.Time { return clock }}
	cfg := &config.Config{Env: "dev", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}

	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc}))
	defer ts.Close()

	const email, password = "owner@example.com", "a-long-test-password"
	if _, err := svc.CreateOwner(ctx, email, password); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateOwner(ctx, "second@example.com", password); err == nil {
		t.Fatal("second owner must be refused")
	}

	jar, _ := cookiejar.New(nil)
	c := &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: "203.0.113.1"}

	st, body := c.do("GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"anonymous"`)

	// CSRF guard: a POST without the custom header is refused.
	req, _ := http.NewRequest("POST", ts.URL+"/api/auth/login", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != 403 {
		t.Fatalf("missing X-Workdesk: got %d", resp.StatusCode)
	}

	st, body = c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": "wrong-password-123"})
	expect(t, st, 401, body, "invalid_credentials")
	st, body = c.do("POST", "/api/auth/login", map[string]string{"email": "nobody@example.com", "password": password})
	expect(t, st, 401, body, "invalid_credentials")

	st, body = c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": password})
	expect(t, st, 200, body, "mfa_setup_required")

	// Pending session cannot reach protected APIs.
	st, body = c.do("GET", "/api/tags", nil)
	expect(t, st, 401, body, "unauthorized")

	st, body = c.do("POST", "/api/auth/totp/setup", nil)
	expect(t, st, 200, body, "otpauth://")
	var setup struct{ Secret string }
	json.Unmarshal(body, &setup)
	seed := decodeB32(t, setup.Secret)

	st, body = c.do("POST", "/api/auth/totp/confirm", map[string]string{"code": "000000"})
	expect(t, st, 401, body, "invalid_code")

	pendingCookie := c.cookie()
	st, body = c.do("POST", "/api/auth/totp/confirm", map[string]string{"code": code(seed, clock)})
	expect(t, st, 200, body, "recovery_codes")
	var conf struct {
		RecoveryCodes []string `json:"recovery_codes"`
	}
	json.Unmarshal(body, &conf)
	if len(conf.RecoveryCodes) != 10 {
		t.Fatalf("want 10 recovery codes, got %d", len(conf.RecoveryCodes))
	}
	if c.cookie() == pendingCookie {
		t.Fatal("session token must rotate after 2FA")
	}

	st, body = c.do("GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"recovery_codes_remaining":10`)

	st, body = c.do("POST", "/api/tags", map[string]string{"name": "urgent", "color": "#ef4444"})
	expect(t, st, 201, body, "urgent")
	st, body = c.do("POST", "/api/tags", map[string]string{"name": "URGENT"})
	expect(t, st, 409, body, "duplicate")
	st, body = c.do("GET", "/api/tags", nil)
	expect(t, st, 200, body, "urgent")
	st, body = c.do("GET", "/api/activity?entity_type=tag", nil)
	expect(t, st, 200, body, `"created"`)

	// Logout, then sign in with TOTP; the code already used must not replay.
	st, _ = c.do("POST", "/api/auth/logout", nil)
	if st != 204 {
		t.Fatalf("logout: %d", st)
	}
	c.ip = "203.0.113.2"
	st, body = c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": password})
	expect(t, st, 200, body, `"mfa_required"`)
	st, body = c.do("POST", "/api/auth/mfa", map[string]string{"code": code(seed, clock)})
	expect(t, st, 401, body, "invalid_code")
	clock = clock.Add(30 * time.Second)
	st, body = c.do("POST", "/api/auth/mfa", map[string]string{"code": code(seed, clock)})
	expect(t, st, 200, body, `"ok"`)

	// Recovery code works once.
	c.do("POST", "/api/auth/logout", nil)
	c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": password})
	st, body = c.do("POST", "/api/auth/mfa", map[string]string{"code": strings.ToUpper(conf.RecoveryCodes[0])})
	expect(t, st, 200, body, `"ok"`)
	c.do("POST", "/api/auth/logout", nil)
	c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": password})
	st, body = c.do("POST", "/api/auth/mfa", map[string]string{"code": conf.RecoveryCodes[0]})
	expect(t, st, 401, body, "invalid_code")

	// Per-IP rate limit on auth endpoints.
	c.ip = "203.0.113.3"
	for i := 0; i < 10; i++ {
		c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": "wrong-password-123"})
	}
	st, body = c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": password})
	expect(t, st, 429, body, "rate_limited")

	// Account lockout: failures above already hit the threshold (2 MFA + 10 password).
	c.ip = "203.0.113.4"
	st, body = c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": password})
	expect(t, st, 429, body, "locked")
	clock = clock.Add(16 * time.Minute)
	st, body = c.do("POST", "/api/auth/login", map[string]string{"email": email, "password": password})
	expect(t, st, 200, body, "mfa_required")

	// Idle expiry: a full session unused for > 7 days is gone.
	clock = clock.Add(30 * time.Second)
	c.do("POST", "/api/auth/mfa", map[string]string{"code": code(seed, clock)})
	st, body = c.do("GET", "/api/tags", nil)
	expect(t, st, 200, body, "urgent")
	clock = clock.Add(8 * 24 * time.Hour)
	st, body = c.do("GET", "/api/tags", nil)
	expect(t, st, 401, body, "unauthorized")

	st, body = c.do("GET", "/healthz", nil)
	expect(t, st, 200, body, `"ok"`)
	st, _ = c.do("GET", "/metrics", nil) // XFF says external → hidden
	if st != 404 {
		t.Fatalf("metrics must be hidden from external clients, got %d", st)
	}
}

type client struct {
	t    *testing.T
	base string
	http *http.Client
	ip   string
}

func (c *client) do(method, path string, body any) (int, []byte) {
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, c.base+path, r)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("X-Workdesk", "1")
	req.Header.Set("X-Forwarded-For", c.ip)
	resp, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, out
}

func (c *client) cookie() string {
	req, _ := http.NewRequest("GET", c.base, nil)
	for _, ck := range c.http.Jar.Cookies(req.URL) {
		if ck.Name == auth.CookieName {
			return ck.Value
		}
	}
	return ""
}

func expect(t *testing.T, got, want int, body []byte, contains string) {
	t.Helper()
	if got != want || !strings.Contains(string(body), contains) {
		t.Fatalf("want %d containing %q, got %d: %s", want, contains, got, body)
	}
}

func code(seed []byte, at time.Time) string { return auth.CodeAt(seed, at) }

func decodeB32(t *testing.T, s string) []byte {
	b, err := auth.DecodeSecret(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
