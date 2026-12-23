package server

import (
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Public pages (help centre, shared pages, calendar feeds) are limited per
// address: 120 a minute, and 20 help-centre searches. Other addresses and the
// signed-in app are untouched.
func TestPublicPageLimits(t *testing.T) {
	pool := testdb.New(t, "server_public_limits")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: time.Hour, IdleTTL: time.Hour}
	cfg := &config.Config{Env: "dev", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc}))
	defer ts.Close()

	get := func(ip, path string) *http.Response {
		t.Helper()
		req, _ := http.NewRequest("GET", ts.URL+path, nil)
		req.Header.Set("X-Forwarded-For", ip)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp
	}

	const bot, other, searcher = "203.0.113.70", "203.0.113.71", "203.0.113.72"
	paths := []string{"/help", "/help/a/1-x", "/s/abcdefghijklmnopqrstuvwxyz", "/cal/abcdefghijklmnopqrstuvwxyz.ics"}
	for i := 0; i < 120; i++ {
		if r := get(bot, paths[i%len(paths)]); r.StatusCode == http.StatusTooManyRequests {
			t.Fatalf("limited after %d pages", i)
		}
	}
	r := get(bot, "/help")
	if r.StatusCode != http.StatusTooManyRequests || r.Header.Get("Retry-After") != "60" {
		t.Fatalf("121st page: %d retry=%q", r.StatusCode, r.Header.Get("Retry-After"))
	}
	if r := get(bot, "/api/auth/me"); r.StatusCode == http.StatusTooManyRequests {
		t.Fatal("the app must not share the public limit")
	}
	if r := get(other, "/help"); r.StatusCode == http.StatusTooManyRequests {
		t.Fatal("another address must not be limited")
	}

	for i := 0; i < 20; i++ {
		if r := get(searcher, "/help?q=reset"); r.StatusCode == http.StatusTooManyRequests {
			t.Fatalf("search limited after %d", i)
		}
	}
	if r := get(searcher, "/help?q=reset"); r.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("21st search: %d", r.StatusCode)
	}
	if r := get(searcher, "/help/a/1-x"); r.StatusCode == http.StatusTooManyRequests {
		t.Fatal("reading articles must still work after the search limit")
	}
}
