package kb

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestSlug(t *testing.T) {
	for title, want := range map[string]string{
		"Reset your password?":         "7-reset-your-password",
		"  C++ & Go: /etc/../passwd  ": "7-c-go-etc-passwd",
		"पासवर्ड बदलें":                "7-पासवर्ड-बदलें",
		"???":                          "7",
		strings.Repeat("a", 90):        "7-" + strings.Repeat("a", 60),
	} {
		if got := slug(7, title); got != want {
			t.Errorf("slug(%q) = %q, want %q", title, got, want)
		}
		if slugID(slug(7, title)) != 7 {
			t.Errorf("slugID round trip for %q", title)
		}
	}
	for _, bad := range []string{"", "x", "-1", "0", "1x-a"} {
		if slugID(bad) != 0 {
			t.Errorf("slugID(%q) accepted", bad)
		}
	}
}

// [[ is shell syntax too: code blocks keep it, on share links as well.
func TestMentionsInCode(t *testing.T) {
	got := plainMentions("See [[Setup]] and [[Setup|this]] and [[Secret]]\n```sh\nif [[ -f x ]]; then\n```\n", map[string]string{"setup": "/help/a/1-setup"})
	want := "See [Setup](/help/a/1-setup) and [this](/help/a/1-setup) and Secret\n```sh\nif [[ -f x ]]; then\n```\n"
	if got != want {
		t.Fatalf("got %q", got)
	}
}

func TestPublicArticles(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "kbpublic")
	site := Site{}
	svc := &Service{DB: pool, Files: &files.Store{Dir: t.TempDir()}, PublicURL: "https://desk.example/", Site: func(context.Context) Site { return site }}
	mux := http.NewServeMux()
	(&Handler{Svc: svc}).Routes(mux)
	visit := func(ctx context.Context, path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", path, nil).WithContext(ctx))
		return w
	}
	see := func(path string, code int, has, not []string) string {
		t.Helper()
		w := visit(ctx, path)
		if w.Code != code {
			t.Fatalf("%s: %d, want %d", path, w.Code, code)
		}
		for _, s := range has {
			if !strings.Contains(w.Body.String(), s) {
				t.Fatalf("%s: missing %q in %s", path, s, w.Body)
			}
		}
		for _, s := range not {
			if strings.Contains(w.Body.String(), s) {
				t.Fatalf("%s: leaks %q", path, s)
			}
		}
		return w.Body.String()
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}

	spaces, err := svc.Spaces(ctx)
	must(err)
	general := spaces[0].ID
	yes, no := true, false
	other, err := svc.CreatePage(ctx, PageInput{SpaceID: &general, Title: sp("Billing basics"), Body: sp("How bills work."), Published: &yes})
	must(err)
	_, err = svc.CreatePage(ctx, PageInput{SpaceID: &general, Title: sp("Internal margins"), Body: sp("Quarterly secretnumbers."), Published: &yes})
	must(err)
	p, err := svc.CreatePage(ctx, PageInput{SpaceID: &general, Title: sp("Get a refund")})
	must(err)
	img, err := svc.PutAsset(ctx, p.ID, "image/png", "a.png", bytes.NewReader(pngBytes(t)))
	must(err)
	later, err := svc.PutAsset(ctx, p.ID, "image/png", "b.png", bytes.NewReader(pngBytes(t)))
	must(err)
	body := "Open the invoice. ![shot](" + img.URL + ")\n\nSee [[Billing basics]] and [[Internal margins]].<script>alert(1)</script>"
	p, err = svc.UpdatePage(ctx, p.ID, PageInput{Body: &body})
	must(err)

	// Off: nothing can be made public, and /help gives nothing away.
	if _, err := svc.MakePublic(ctx, p.ID, 0); !errors.Is(err, ErrConflict) {
		t.Fatalf("made public with the site off: %v", err)
	}
	site.Name = "Acme"
	see("/help", 404, nil, []string{"Acme"})
	site.On = true
	see("/help", 200, []string{"Acme Help", "no articles here yet"}, []string{"Billing"})

	// Drafts, and text someone else changed meanwhile, are refused.
	if _, err := svc.MakePublic(ctx, p.ID, 0); !errors.Is(err, ErrInvalid) {
		t.Fatalf("draft made public: %v", err)
	}
	p, err = svc.UpdatePage(ctx, p.ID, PageInput{Published: &yes})
	must(err)
	if _, err := svc.MakePublic(ctx, p.ID, p.Version+1); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale version made public: %v", err)
	}
	a, err := svc.MakePublic(ctx, p.ID, p.Version)
	must(err)
	path := "/help/a/" + slug(p.ID, "Get a refund")
	if a.URL != "https://desk.example"+path || a.Stale || a.Views != 0 {
		t.Fatalf("public: %+v", a)
	}
	_, err = svc.MakePublic(ctx, other.ID, 0)
	must(err)

	// The page: public links work, private titles are text, scripts are gone.
	imgPath := "/help/i/" + strconv.FormatInt(img.ID, 10)
	see(path, 200, []string{"<h1>Get a refund</h1>", `href="/help/a/` + slug(other.ID, "Billing basics") + `"`, "and Internal margins.", `src="` + imgPath + `"`, `rel="canonical" href="` + a.URL}, []string{"<script", "/api/kb/"})
	see(imgPath, 200, nil, nil)
	see("/help/i/"+strconv.FormatInt(later.ID, 10), 404, nil, nil) // not in the public copy
	if w := visit(ctx, "/help/a/"+strconv.FormatInt(p.ID, 10)+"-old-title"); w.Code != 302 || w.Header().Get("Location") != path {
		t.Fatalf("old title: %d %s", w.Code, w.Header().Get("Location"))
	}
	// Only outside visits count.
	visit(auth.WithSession(ctx, &auth.Session{UserID: 1}), path)
	if a, _ = svc.Public(ctx, p.ID); a.Views != 1 || a.LastViewedAt == nil {
		t.Fatalf("views: %+v", a)
	}

	see("/help", 200, []string{"Get a refund", "Billing basics", spaces[0].Name}, []string{"margins"})
	see("/help/c/"+slug(general, spaces[0].Name), 200, []string{"Get a refund"}, []string{"margins"})
	see("/help/c/999999", 404, nil, nil)
	see("/help?q=refund", 200, []string{path, "noindex"}, []string{"Billing basics</a>"})
	see("/help?q=secretnumbers", 200, []string{"No article matches"}, nil)
	see("/help?q=%27%3B%26%21%00%FF", 200, []string{"No article matches"}, nil)
	see("/help/sitemap.xml", 200, []string{"<loc>" + a.URL + "</loc>"}, []string{"margins"})
	see("/help/nope", 404, nil, nil)

	// Edits stay with the team until the public copy is updated.
	draft := "Half-written new steps"
	p, err = svc.UpdatePage(ctx, p.ID, PageInput{Body: &draft, Title: sp("Refund steps")})
	must(err)
	see(path, 200, []string{"Open the invoice"}, []string{"Half-written", "Refund steps"})
	see("/help?q=half-written", 200, []string{"No article matches"}, nil)
	d, err := svc.Detail(ctx, p.ID)
	must(err)
	if d.Public == nil || !d.Public.Stale {
		t.Fatalf("not marked stale: %+v", d.Public)
	}
	a, err = svc.MakePublic(ctx, p.ID, p.Version)
	must(err)
	if a.Stale || a.Views != 2 || !strings.HasSuffix(a.URL, "-refund-steps") {
		t.Fatalf("after update: %+v", a)
	}
	see("/help/a/"+slug(p.ID, "Refund steps"), 200, []string{"Half-written"}, nil)
	see(imgPath, 404, nil, nil) // no longer shown

	// Replies can link to it; a private article has no address.
	arts, err := svc.Articles(ctx, "", false, 20)
	must(err)
	for _, x := range arts {
		if (x.URL != "") != (x.ID == p.ID || x.ID == other.ID) {
			t.Fatalf("article url: %+v", x)
		}
	}

	// Private, unpublished, and moved out with its parent: gone at once.
	must(svc.MakePrivate(ctx, other.ID))
	if err := svc.MakePrivate(ctx, other.ID); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("second MakePrivate: %v", err)
	}
	see("/help/a/"+strconv.FormatInt(other.ID, 10), 404, nil, []string{"Billing"})
	_, err = svc.UpdatePage(ctx, p.ID, PageInput{Published: &no})
	must(err)
	_, err = svc.UpdatePage(ctx, p.ID, PageInput{Published: &yes})
	must(err)
	if x, _ := svc.Public(ctx, p.ID); x != nil {
		t.Fatal("publishing again made it public again")
	}
	_, err = svc.MakePublic(ctx, p.ID, 0)
	must(err)
	_, err = svc.UpdatePage(ctx, p.ID, PageInput{ParentID: &other.ID})
	must(err)
	// Moving the parent out of the knowledge base takes the child along.
	var inbox int64
	must(pool.QueryRow(ctx, `SELECT id FROM spaces WHERE kind = 'inbox'`).Scan(&inbox))
	_, err = svc.UpdatePage(ctx, other.ID, PageInput{SpaceID: &inbox})
	must(err)
	if x, _ := svc.Public(ctx, p.ID); x != nil {
		t.Fatal("still public after its parent left the knowledge base")
	}
	see("/help/a/"+strconv.FormatInt(p.ID, 10), 404, nil, nil)

	// Switched off again: everything 404s, images included.
	site.On = false
	see("/help/sitemap.xml", 404, nil, []string{"<loc>"})
}
