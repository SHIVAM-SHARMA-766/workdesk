package settings

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestOrganisationBasics(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "settings_org")
	s := &Store{DB: pool, Files: &files.Store{Dir: t.TempDir()}}
	mux := http.NewServeMux()
	s.Routes(mux, func(h http.HandlerFunc) http.HandlerFunc { return h })
	call := func(method, path, ctype, body string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if ctype != "" {
			r.Header.Set("Content-Type", ctype)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	patch := func(body string) *httptest.ResponseRecorder {
		return call("PATCH", "/api/settings", "application/json", body)
	}

	// Time zone: a real IANA zone or nothing.
	if loc := s.Location(ctx); loc.String() != "UTC" {
		t.Fatalf("default zone %s", loc)
	}
	for _, bad := range []string{`"Mars/Base"`, `"EST"`, `"Local"`, `5`} {
		if w := patch(`{"timezone":` + bad + `}`); w.Code != 400 {
			t.Fatalf("zone %s: %d", bad, w.Code)
		}
	}
	if w := patch(`{"timezone":"Asia/Kolkata"}`); w.Code != 200 || !strings.Contains(w.Body.String(), `"timezone":"Asia/Kolkata"`) {
		t.Fatalf("zone: %d %s", w.Code, w.Body)
	}
	if loc := s.Location(ctx); loc.String() != "Asia/Kolkata" {
		t.Fatalf("zone %s", loc)
	}
	if w := patch(`{"timezone":"UTC"}`); w.Code != 200 {
		t.Fatalf("UTC: %d", w.Code)
	}

	// Sender name: the company name unless set; no header tricks.
	patch(`{"org_name":"Acme"}`)
	if got := s.SystemFrom(ctx); got != "Acme" {
		t.Fatalf("from: %q", got)
	}
	for _, bad := range []string{`"A\r\nBcc: x@y.z"`, `"<x@y.z>"`, `"a \"b\""`, `"` + strings.Repeat("x", 81) + `"`} {
		if w := patch(`{"system_from_name":` + bad + `}`); w.Code != 400 {
			t.Fatalf("from %s: %d", bad, w.Code)
		}
	}
	patch(`{"system_from_name":"Acme Support Team"}`)
	if got := s.SystemFrom(ctx); got != "Acme Support Team" {
		t.Fatalf("from: %q", got)
	}
	// The logo is set only through its own endpoint.
	if w := patch(`{"logo":"abc"}`); w.Code != 400 {
		t.Fatalf("logo through PATCH: %d", w.Code)
	}

	// Logo: raster images only, at most 512 KB; public to read.
	png := "\x89PNG\r\n\x1a\n" + strings.Repeat("\x00", 64)
	if w := call("PUT", "/api/settings/logo", "image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`); w.Code != 400 {
		t.Fatalf("svg: %d", w.Code)
	}
	if w := call("PUT", "/api/settings/logo", "image/png", png+strings.Repeat("x", 512<<10)); w.Code != 400 {
		t.Fatalf("big: %d", w.Code)
	}
	if w := call("GET", "/api/branding/logo", "", ""); w.Code != 404 {
		t.Fatalf("no logo yet: %d", w.Code)
	}
	w := call("PUT", "/api/settings/logo", "image/png", png)
	var st Settings
	json.Unmarshal(w.Body.Bytes(), &st)
	if w.Code != 200 || len(st.Logo) != 64 {
		t.Fatalf("upload: %d %s", w.Code, w.Body)
	}
	var b Branding
	w = call("GET", "/api/branding", "", "")
	json.Unmarshal(w.Body.Bytes(), &b)
	if w.Code != 200 || b.OrgName != "Acme" || b.Logo != st.Logo {
		t.Fatalf("branding: %d %s", w.Code, w.Body)
	}
	w = call("GET", "/api/branding/logo?v="+st.Logo, "", "")
	if w.Code != 200 || w.Body.String() != png || w.Header().Get("Content-Type") != "image/png" ||
		w.Header().Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("serve: %d %v", w.Code, w.Header())
	}
	if w := call("GET", "/api/branding/logo?v=old", "", ""); w.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("stale url cached: %v", w.Header())
	}
	if w := call("DELETE", "/api/settings/logo", "", ""); w.Code != 200 {
		t.Fatalf("remove: %d", w.Code)
	}
	if w := call("GET", "/api/branding/logo", "", ""); w.Code != 404 {
		t.Fatalf("after remove: %d", w.Code)
	}
}
