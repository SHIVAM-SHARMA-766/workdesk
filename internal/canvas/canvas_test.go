package canvas

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func sp(s string) *string { return &s }

func TestCanvas(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "canvas")
	clock := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	svc := &Service{DB: pool, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock }}
	h := &Handler{Svc: svc}

	if _, err := svc.Create(ctx, DrawingInput{Mode: sp("fancy")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad mode: %v", err)
	}
	d, err := svc.Create(ctx, DrawingInput{Title: sp("  VPC   layout "), Mode: sp("clean")})
	if err != nil || d.Title != "VPC layout" || len(d.Pages) != 1 || d.Pages[0].Name != "Page 1" {
		t.Fatalf("create: %+v %v", d, err)
	}
	pg := d.Pages[0]

	scene := json.RawMessage(`{"elements":[
		{"id":"a","type":"rectangle","x":0,"y":0},
		{"id":"b","type":"text","text":"Load balancer","x":10,"y":10},
		{"id":"c","type":"ellipse","isDeleted":true}],
		"appState":{"viewBackgroundColor":"#fff","selectedElementIds":{"a":true},"zoom":{"value":2},"collaborators":{}}}`)
	m, err := svc.UpdatePage(ctx, pg.ID, PageInput{Scene: scene, Version: 1})
	if err != nil || m.Version != 2 {
		t.Fatalf("save: %+v %v", m, err)
	}
	p, _ := svc.Page(ctx, pg.ID)
	var stored struct {
		Elements []map[string]any `json:"elements"`
		AppState map[string]any   `json:"appState"`
	}
	json.Unmarshal(p.Scene, &stored)
	if len(stored.Elements) != 2 || stored.AppState["viewBackgroundColor"] != "#fff" || stored.AppState["selectedElementIds"] != nil || stored.AppState["zoom"] != nil {
		t.Fatalf("normalised scene: %+v", stored)
	}
	if _, err := svc.UpdatePage(ctx, pg.ID, PageInput{Scene: scene, Version: 1}); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale save: %v", err)
	}
	if _, err := svc.UpdatePage(ctx, pg.ID, PageInput{Scene: json.RawMessage(`{"elements":[{"x":1}]}`), Version: 2}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("element without type: %v", err)
	}
	if _, err := svc.UpdatePage(ctx, pg.ID, PageInput{Scene: json.RawMessage(`[1,2]`), Version: 2}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("non-object scene: %v", err)
	}

	// Coalescing: quick saves share a snapshot; after the window a new one appears.
	svc.UpdatePage(ctx, pg.ID, PageInput{Scene: scene, Version: 2})
	vs, _ := svc.Versions(ctx, pg.ID)
	if len(vs) != 2 {
		t.Fatalf("versions after quick saves: %d", len(vs))
	}
	clock = clock.Add(11 * time.Minute)
	svc.UpdatePage(ctx, pg.ID, PageInput{Scene: json.RawMessage(`{"elements":[]}`), Version: 3})
	vs, _ = svc.Versions(ctx, pg.ID)
	if len(vs) != 3 || vs[1].Elements != 2 || vs[0].Elements != 0 {
		t.Fatalf("versions: %+v", vs)
	}
	old, err := svc.VersionScene(ctx, pg.ID, vs[1].ID)
	if err != nil || !strings.Contains(string(old.Scene), "Load balancer") {
		t.Fatalf("version scene: %v", err)
	}

	// Pages.
	p2, err := svc.AddPage(ctx, d.ID, PageInput{})
	if err != nil || p2.Name != "Page 2" {
		t.Fatalf("add page: %+v %v", p2, err)
	}
	if _, err := svc.UpdatePage(ctx, p2.ID, PageInput{Name: sp("")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty page name: %v", err)
	}
	svc.UpdatePage(ctx, p2.ID, PageInput{Name: sp("Network"), Scene: json.RawMessage(`{"elements":[{"type":"text","text":"Transit gateway"}]}`), Version: 1})
	if err := svc.DeletePage(ctx, pg.ID); err != nil {
		t.Fatal(err)
	}
	if err := svc.DeletePage(ctx, p2.ID); !errors.Is(err, ErrConflict) {
		t.Fatalf("deleting last page: %v", err)
	}

	// Images: stored by Excalidraw file id, served inert.
	if err := svc.PutFile(ctx, d.ID, "bad id!", "image/png", strings.NewReader("x")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad file id: %v", err)
	}
	if err := svc.PutFile(ctx, d.ID, "f1", "text/html", strings.NewReader("<script>")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("html as image: %v", err)
	}
	svg := `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`
	if err := svc.PutFile(ctx, d.ID, "svg1", "image/svg+xml", strings.NewReader(svg)); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/api/drawings/x/files/svg1", nil)
	req.SetPathValue("id", itoa(d.ID))
	req.SetPathValue("fid", "svg1")
	rec := httptest.NewRecorder()
	h.getFile(rec, req)
	if rec.Code != 200 || rec.Body.String() != svg || !strings.Contains(rec.Header().Get("Content-Security-Policy"), "sandbox") ||
		rec.Header().Get("Content-Disposition") != "attachment" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("svg served unsafely: %d %v", rec.Code, rec.Header())
	}
	if ids, _ := svc.FileIDs(ctx, d.ID); len(ids) != 1 || ids[0] != "svg1" {
		t.Fatalf("file ids: %v", ids)
	}
	// Thumbnails say which first page and version they show; anything else
	// (none yet, unknown, older, or another page) is stale. Empty pages need none.
	stale := func(want, empty bool) {
		t.Helper()
		got, _ := svc.Get(ctx, d.ID)
		if got.ThumbStale != want || got.Empty != empty || got.FirstPageID != p2.ID {
			t.Fatalf("stale %v empty %v page %d, want %v %v %d", got.ThumbStale, got.Empty, got.FirstPageID, want, empty, p2.ID)
		}
	}
	stale(true, false)
	png := func() *bytes.Reader { return bytes.NewReader([]byte("\x89PNG fake")) }
	if err := svc.PutThumb(ctx, d.ID, 0, 0, png()); err != nil {
		t.Fatal(err)
	}
	if got, _ := svc.Get(ctx, d.ID); !got.HasThumb || got.PageCount != 1 {
		t.Fatalf("thumb flag: %+v", got)
	}
	stale(true, false)
	if err := svc.PutThumb(ctx, d.ID, pg.ID, 2, png()); err != nil {
		t.Fatal(err)
	}
	stale(true, false)
	if err := svc.PutThumb(ctx, d.ID, p2.ID, 2, png()); err != nil {
		t.Fatal(err)
	}
	stale(false, false)
	svc.UpdatePage(ctx, p2.ID, PageInput{Scene: json.RawMessage(`{"elements":[{"type":"text","text":"Transit gateway"},{"type":"rectangle"}]}`), Version: 2})
	stale(true, false)
	svc.UpdatePage(ctx, p2.ID, PageInput{Scene: json.RawMessage(`{"elements":[]}`), Version: 3})
	stale(false, true)
	svc.UpdatePage(ctx, p2.ID, PageInput{Scene: json.RawMessage(`{"elements":[{"type":"text","text":"Transit gateway"}]}`), Version: 4})
	if err := svc.PutThumb(ctx, d.ID, p2.ID, 5, png()); err != nil {
		t.Fatal(err)
	}
	stale(false, false)

	// Raw uploads are allowed only for drawing images, and still need the CSRF header.
	httpx.RawUploadAllowed = IsRawUpload
	defer func() { httpx.RawUploadAllowed = func(*http.Request) bool { return false } }()
	ok := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })
	guard := httpx.RequireJSON(ok)
	try := func(method, path, ctype string, csrf bool) int {
		r := httptest.NewRequest(method, path, strings.NewReader("data"))
		r.Header.Set("Content-Type", ctype)
		if csrf {
			r.Header.Set("X-Workdesk", "1")
		}
		w := httptest.NewRecorder()
		guard.ServeHTTP(w, r)
		return w.Code
	}
	for _, c := range []struct {
		method, path, ctype string
		csrf                bool
		want                int
	}{
		{"PUT", "/api/drawings/1/files/abc", "image/png", true, 204},
		{"PUT", "/api/drawings/1/thumbnail", "image/png", true, 204},
		{"PUT", "/api/drawings/1/files/abc", "image/png", false, 403},
		{"PUT", "/api/drawings/1/files/abc", "text/html", true, 415},
		{"PUT", "/api/tickets/1/tags/2", "image/png", true, 415},
		{"POST", "/api/drawings/1/files/abc", "image/png", true, 415},
	} {
		if got := try(c.method, c.path, c.ctype, c.csrf); got != c.want {
			t.Errorf("%s %s (%s, csrf=%v): got %d want %d", c.method, c.path, c.ctype, c.csrf, got, c.want)
		}
	}

	// Search over titles and element text; resolver.
	if res, _ := svc.Search(ctx, "transit", 5); len(res) != 1 || res[0].ID != d.ID || !strings.Contains(res[0].Snippet, "Transit gateway") {
		t.Fatalf("search: %+v", res)
	}
	if l, href, err := svc.ResolveDrawing(ctx, d.ID); err != nil || l != "VPC layout" || href != "/canvas/"+itoa(d.ID) {
		t.Fatalf("resolve: %s %s %v", l, href, err)
	}
	if list, _ := svc.List(ctx, "gateway"); len(list) != 1 {
		t.Fatalf("list filter: %d", len(list))
	}
	if err := svc.Delete(ctx, d.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.ResolveDrawing(ctx, d.ID); err == nil {
		t.Fatal("deleted drawing still resolves")
	}
}

func itoa(i int64) string { b, _ := json.Marshal(i); return string(b) }
