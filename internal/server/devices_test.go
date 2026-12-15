package server

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// The signed-in device list: own live sessions only, and ending one, the
// others, or none of somebody else's.
func TestDevices(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_devices")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour, Now: func() time.Time { return clock }}
	cfg := &config.Config{Env: "dev", PublicURL: "https://desk.example", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc}))
	defer ts.Close()
	newClient := func(ip string) *client {
		jar, _ := cookiejar.New(nil)
		return &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: ip}
	}
	const email, pw = "owner@example.com", "a-long-test-password"
	if _, err := svc.CreateOwner(ctx, email, pw); err != nil {
		t.Fatal(err)
	}
	var seed []byte
	a, b, c := newClient("203.0.113.1"), newClient("203.0.113.2"), newClient("203.0.113.3")
	for _, x := range []*client{a, b, c} {
		signIn(t, x, email, pw, &clock, &seed)
	}
	// A sign-in that stopped at the second factor is not a device.
	half := newClient("203.0.113.4")
	half.do("POST", "/api/auth/login", map[string]string{"email": email, "password": pw})
	// Somebody else's session.
	var foreign int64
	if err := pool.QueryRow(ctx, `WITH u AS (INSERT INTO users (email, password_hash, role, status) VALUES ('other@example.com', 'x', 'agent', 'active') RETURNING id)
		INSERT INTO sessions (token_hash, user_id, mfa_passed, expires_at, last_seen_at) SELECT '\x01', id, true, $1, $2 FROM u RETURNING id`, clock.Add(time.Hour), clock).Scan(&foreign); err != nil {
		t.Fatal(err)
	}

	list := func(x *client) []auth.Device {
		t.Helper()
		st, body := x.do("GET", "/api/auth/devices", nil)
		expect(t, st, 200, body, "items")
		var out struct{ Items []auth.Device }
		json.Unmarshal(body, &out)
		return out.Items
	}
	ds := list(a)
	if len(ds) != 3 || !ds[0].Current || ds[0].IP != "203.0.113.1" || ds[1].Current || ds[1].IP != "203.0.113.3" {
		t.Fatalf("devices: %+v", ds)
	}
	for id, want := range map[int64]int{ds[0].ID: 400, foreign: 404, 999999: 404} {
		if st, body := a.do("DELETE", "/api/auth/devices/"+itoa(id), nil); st != want {
			t.Fatalf("delete %d: %d %s, want %d", id, st, body, want)
		}
	}
	if st, body := a.do("DELETE", "/api/auth/devices/"+itoa(ds[1].ID), nil); st != 204 {
		t.Fatalf("sign out c: %d %s", st, body)
	}
	if st, _ := c.do("GET", "/api/auth/devices", nil); st != 401 {
		t.Fatalf("c still signed in: %d", st)
	}
	if st, _ := b.do("POST", "/api/auth/logout-others", nil); st != 204 {
		t.Fatalf("logout others: %d", st)
	}
	if st, _ := a.do("GET", "/api/auth/devices", nil); st != 401 {
		t.Fatalf("a still signed in: %d", st)
	}
	if ds = list(b); len(ds) != 1 || !ds[0].Current {
		t.Fatalf("b's devices: %+v", ds)
	}
	var left int
	pool.QueryRow(ctx, `SELECT count(*) FROM sessions WHERE id=$1`, foreign).Scan(&left)
	if left != 1 {
		t.Fatal("someone else's session was ended")
	}
	// Idle sessions drop off the list before the cleanup runs.
	signIn(t, a, email, pw, &clock, &seed)
	clock = clock.Add(6 * 24 * time.Hour)
	list(a)
	clock = clock.Add(2 * 24 * time.Hour)
	if ds = list(a); len(ds) != 1 {
		t.Fatalf("idle device listed: %+v", ds)
	}
}
