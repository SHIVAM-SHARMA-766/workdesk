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

// Settings → IP restrictions: on, only listed networks reach the API, signed
// in or not; nobody can lock themself out; the server's command opens it.
func TestIPRestrictions(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_ipaccess")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour, Now: func() time.Time { return clock }}
	cfg := &config.Config{Env: "dev", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc}))
	defer ts.Close()
	newClient := func(ip string) *client {
		jar, _ := cookiejar.New(nil)
		return &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: ip}
	}
	const pw, home, cafe = "a-long-test-password", "203.0.113.50", "198.51.100.9"
	if _, err := svc.CreateOwner(ctx, "owner@example.com", pw); err != nil {
		t.Fatal(err)
	}
	owner := newClient(home)
	var seed []byte
	signIn(t, owner, "owner@example.com", pw, &clock, &seed)

	const base = "/api/settings/ip-access"
	type state struct {
		On       bool
		YourIP   string `json:"your_ip"`
		Networks []struct {
			ID      int64
			Network string
			Label   string
			Yours   bool
		}
		Outside []struct{ Name, IP string }
	}
	do := func(method, path string, in any, want int, code string) (s state) {
		t.Helper()
		st, body := owner.do(method, base+path, in)
		expect(t, st, want, body, code)
		json.Unmarshal(body, &s)
		return s
	}
	add := func(network string) map[string]string {
		return map[string]string{"network": network, "label": " Head  office "}
	}

	// The list is checked and tidied before anything is enforced.
	do("PATCH", "", map[string]bool{"on": true}, 409, "locks_you_out")
	for _, bad := range []string{"", "office", "300.1.1.1", "10.0.0.0/33", "fe80::1%eth0", "0.0.0.0/0", "::/0", "::ffff:10.0.0.0/104"} {
		do("POST", "/networks", add(bad), 400, "invalid_network")
	}
	s := do("POST", "/networks", add("10.1.2.3/8"), 200, `"10.0.0.0/8"`)
	if s.On || s.Networks[0].Yours || s.Networks[0].Label != "Head office" || s.YourIP != home || len(s.Outside) != 1 || s.Outside[0].IP != home {
		t.Fatalf("listed: %+v", s)
	}
	do("POST", "/networks", add("10.9.9.9/8"), 409, "duplicate")
	do("POST", "/networks", add("2001:DB8::/32"), 200, `"2001:db8::/32"`)
	do("PATCH", "", map[string]bool{"on": true}, 409, "locks_you_out")
	s = do("POST", "/networks", add(home), 200, home+"/32")
	mine := s.Networks[2]
	if !mine.Yours || len(s.Outside) != 0 {
		t.Fatalf("own address: %+v", s)
	}
	do("PATCH", "", map[string]string{}, 400, "invalid_setting")

	// On: the same session stops working elsewhere, and so does signing in.
	do("PATCH", "", map[string]bool{"on": true}, 200, `"on":true`)
	owner.ip = cafe
	st, body := owner.do("GET", "/api/tags", nil)
	expect(t, st, 403, body, "ip_blocked")
	st, body = owner.do("GET", "/api/auth/me", nil)
	expect(t, st, 200, body, `"ip":"`+cafe+`"`)
	expect(t, st, 200, body, `"ip_blocked"`)
	stranger := newClient(cafe)
	for _, p := range []string{"/api/auth/login", "/api/auth/forgot", "/api/auth/invite/accept", "/api/auth/reset"} {
		st, body = stranger.do("POST", p, map[string]string{"email": "owner@example.com", "password": pw})
		expect(t, st, 403, body, "ip_blocked")
	}
	st, body = stranger.do("GET", "/api/branding", nil)
	expect(t, st, 200, body, "")
	if st, _ = stranger.do("GET", "/healthz", nil); st != 200 {
		t.Fatalf("healthz: %d", st)
	}
	// Listed networks work, IPv6 included.
	for _, ip := range []string{"10.200.1.1", "2001:db8:1::5", home} {
		owner.ip = ip
		st, body = owner.do("GET", "/api/tags", nil)
		expect(t, st, 200, body, "")
	}

	// No change may leave the person making it outside.
	path := "/networks/" + itoa(mine.ID)
	do("DELETE", path, nil, 409, "locks_you_out")
	do("PUT", path, add(cafe), 409, "locks_you_out")
	do("PUT", path, add("203.0.113.0/24"), 200, `"203.0.113.0/24"`)
	do("PUT", "/networks/9999", add(cafe), 404, "")
	do("DELETE", "/networks/9999", nil, 404, "")
	do("DELETE", "/networks/"+itoa(s.Networks[0].ID), nil, 200, "")
	owner.ip = "10.200.1.1"
	st, body = owner.do("GET", "/api/tags", nil)
	expect(t, st, 403, body, "ip_blocked")

	// The way back in from the server; the list stays.
	if was, err := svc.OpenIPAccess(ctx); err != nil || !was {
		t.Fatalf("open: %v %v", was, err)
	}
	if was, err := svc.OpenIPAccess(ctx); err != nil || was {
		t.Fatalf("open twice: %v %v", was, err)
	}
	s = do("GET", "", nil, 200, "")
	if s.On || len(s.Networks) != 2 {
		t.Fatalf("after opening: %+v", s)
	}
	st, body = owner.do("GET", "/api/audit?area=settings", nil)
	for _, w := range []string{"turned on", "turned off from the server", "removed 10.0.0.0/8 (Head office)", "changed 203.0.113.50/32 (Head office) to 203.0.113.0/24"} {
		expect(t, st, 200, body, w)
	}

	// Admins only.
	pool.Exec(ctx, `UPDATE users SET role='agent', modules='{tickets}'`)
	do("GET", "", nil, 403, "admin_only")
	do("POST", "/networks", add(cafe), 403, "admin_only")
}
