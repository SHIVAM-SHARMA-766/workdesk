package kb

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

type fakeTickets struct{}

func (fakeTickets) TicketBrief(_ context.Context, id int64) (*helpdesk.TicketBrief, error) {
	if id != 7 {
		return nil, entity.ErrNotFound
	}
	return &helpdesk.TicketBrief{ID: 7, Subject: "Disk full on [prod] db", RequesterEmail: "ops@x.io",
		FirstText: "Postgres stopped\nno space left", LastReply: "Rotated WAL and added 20 GB"}, nil
}

func sp(s string) *string { return &s }
func ip(i int64) *int64   { return &i }

func TestKB(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "kb")
	clock := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	svc := &Service{DB: pool, Tickets: fakeTickets{}, PublicURL: "https://desk.example", Now: func() time.Time { return clock },
		IssueIDByKey: func(_ context.Context, key string) (int64, error) {
			if key == "WD-1" {
				return 42, nil
			}
			return 0, entity.ErrNotFound
		}}

	spaces, err := svc.Spaces(ctx)
	if err != nil || len(spaces) != 3 || spaces[0].Key != "notes" {
		t.Fatalf("default spaces: %+v %v", spaces, err)
	}
	notes := spaces[0].ID
	if _, err := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Bad [title]")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bracket title accepted: %v", err)
	}

	k8s, _ := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Kubernetes"), Body: sp("Cluster notes")})
	ingress, err := svc.CreatePage(ctx, PageInput{SpaceID: &notes, ParentID: &k8s.ID, Title: sp("Ingress"),
		Body: sp("See [[kubernetes]], [[Helm|charts]], [[ticket:7]], [[ticket:999]], [[task:WD-1]], [[issue:WD-1|same task, older spelling]].\n```\n[[Not A Link]]\n```")})
	if err != nil {
		t.Fatal(err)
	}
	d, _ := svc.Detail(ctx, ingress.ID)
	if len(d.Missing) != 1 || d.Missing[0] != "Helm" || d.Resolved["kubernetes"] != k8s.ID || len(d.Path) != 1 || d.Path[0].ID != k8s.ID {
		t.Fatalf("links: missing=%v resolved=%v path=%v", d.Missing, d.Resolved, d.Path)
	}
	var mentions int
	pool.QueryRow(ctx, `SELECT count(*) FROM links WHERE src_type='page' AND src_id=$1 AND kind='mention'`, ingress.ID).Scan(&mentions)
	if mentions != 2 {
		t.Fatalf("mentions (ticket 7 + WD-1, not 999): %d", mentions)
	}
	if kd, _ := svc.Detail(ctx, k8s.ID); len(kd.Backlinks) != 1 || kd.Backlinks[0].ID != ingress.ID || len(kd.Children) != 1 {
		t.Fatalf("backlinks/children: %+v", kd)
	}
	helm, _ := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("helm")}) // adopts the dangling link
	if d, _ := svc.Detail(ctx, ingress.ID); len(d.Missing) != 0 {
		t.Fatalf("link not adopted: %v", d.Missing)
	}
	if hd, _ := svc.Detail(ctx, helm.ID); len(hd.Backlinks) != 1 {
		t.Fatal("helm backlink missing")
	}
	// Renaming keeps existing links pointed at the page.
	if _, err := svc.UpdatePage(ctx, k8s.ID, PageInput{Title: sp("K8s")}); err != nil {
		t.Fatal(err)
	}
	if kd, _ := svc.Detail(ctx, k8s.ID); len(kd.Backlinks) != 1 {
		t.Fatal("rename broke backlinks")
	}

	// Optimistic concurrency.
	cur, _ := svc.Page(ctx, ingress.ID)
	if _, err := svc.UpdatePage(ctx, ingress.ID, PageInput{Body: sp("v2"), Version: cur.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdatePage(ctx, ingress.ID, PageInput{Body: sp("stale tab"), Version: cur.Version}); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale write accepted: %v", err)
	}
	// Autosaves coalesce; a later edit makes a new version; restore brings v1 back.
	svc.UpdatePage(ctx, ingress.ID, PageInput{Body: sp("v3")})
	vs, _ := svc.Versions(ctx, ingress.ID)
	if len(vs) != 2 {
		t.Fatalf("coalescing: %d versions", len(vs))
	}
	clock = clock.Add(11 * time.Minute)
	svc.UpdatePage(ctx, ingress.ID, PageInput{Body: sp("v4")})
	vs, _ = svc.Versions(ctx, ingress.ID)
	if len(vs) != 3 {
		t.Fatalf("new version after window: %d", len(vs))
	}
	first := vs[len(vs)-1]
	restored, err := svc.Restore(ctx, ingress.ID, first.ID)
	if err != nil || !strings.HasPrefix(restored.Body, "See [[kubernetes]]") {
		t.Fatalf("restore: %+v %v", restored.Body, err)
	}
	if vs, _ = svc.Versions(ctx, ingress.ID); len(vs) != 4 {
		t.Fatalf("restore should add a version, have %d", len(vs))
	}

	// Moves: no cycles; moving to another space takes children along.
	if _, err := svc.UpdatePage(ctx, k8s.ID, PageInput{ParentID: &ingress.ID}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("cycle accepted: %v", err)
	}
	eng, _ := svc.CreateSpace(ctx, SpaceInput{Name: "Engineering"})
	if eng.Key != "engineering" {
		t.Fatalf("space key: %q", eng.Key)
	}
	if _, err := svc.UpdatePage(ctx, k8s.ID, PageInput{SpaceID: &eng.ID}); err != nil {
		t.Fatal(err)
	}
	if moved, _ := svc.Page(ctx, ingress.ID); moved.SpaceID != eng.ID {
		t.Fatal("child did not move with parent")
	}
	if err := svc.DeleteSpace(ctx, eng.ID); !errors.Is(err, ErrConflict) {
		t.Fatalf("deleting non-empty space: %v", err)
	}

	// Templates, daily, clip, ticket -> article.
	rb, _ := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Restart API"), Template: "runbook"})
	if !strings.Contains(rb.Body, "# Restart API") || !strings.Contains(rb.Body, "2026-12-08") {
		t.Fatalf("template: %s", rb.Body)
	}
	// Reply-box articles: shared spaces only (never the journal), by words or
	// suggested from a ticket subject.
	// Articles start as drafts; drafts are never offered in replies.
	reset, err := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Reset a password"), Body: sp("Open **Settings** and pick Reset.")})
	if err != nil || reset.PublishedAt != nil {
		t.Fatalf("new article should be a draft: %+v %v", reset, err)
	}
	if got, _ := svc.Articles(ctx, "reset pass", false, 8); len(got) != 0 {
		t.Fatalf("draft offered in replies: %+v", got)
	}
	ov, err := svc.Overview(ctx)
	if err != nil || len(ov.Drafts) == 0 || ov.Drafts[0].ID != reset.ID || !ov.Drafts[0].Draft {
		t.Fatalf("overview drafts: %+v %v", ov, err)
	}
	yes, no := true, false
	if reset, err = svc.UpdatePage(ctx, reset.ID, PageInput{Published: &yes}); err != nil || reset.PublishedAt == nil || reset.Version != 1 {
		t.Fatalf("publish: %+v %v", reset, err)
	}
	ov, _ = svc.Overview(ctx)
	found := false
	for _, c := range ov.Categories {
		for _, a := range c.Articles {
			found = found || a.ID == reset.ID
		}
	}
	if !found || len(ov.Recent) == 0 || ov.Recent[0].ID != reset.ID {
		t.Fatalf("overview after publish: %+v", ov)
	}
	if _, err := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Published at once"), Published: &yes}); err != nil {
		t.Fatal(err)
	}
	if got, _ := svc.Articles(ctx, "published once", false, 8); len(got) != 1 {
		t.Fatalf("created published: %+v", got)
	}
	if _, err := svc.UpdatePage(ctx, reset.ID, PageInput{Published: &no}); err != nil {
		t.Fatal(err)
	}
	if got, _ := svc.Articles(ctx, "reset pass", false, 8); len(got) != 0 {
		t.Fatalf("unpublished still offered: %+v", got)
	}
	if _, err := svc.UpdatePage(ctx, reset.ID, PageInput{Published: &yes}); err != nil {
		t.Fatal(err)
	}
	if got, err := svc.Articles(ctx, "reset pass", false, 8); err != nil || len(got) != 1 || got[0].Title != "Reset a password" || strings.Contains(got[0].Snippet, "**") {
		t.Fatalf("articles by words: %+v %v", got, err)
	}
	if got, _ := svc.Articles(ctx, "Re: cannot reset my password please", true, 8); len(got) != 1 {
		t.Fatalf("suggested: %+v", got)
	}
	if got, _ := svc.Articles(ctx, "the and", true, 8); len(got) != 0 {
		t.Fatalf("stop words suggested: %+v", got)
	}
	if got, err := svc.Articles(ctx, "", false, 8); err != nil || len(got) == 0 {
		t.Fatalf("recent articles: %v", err)
	}
	d1, _ := svc.Daily(ctx, "")
	d2, _ := svc.Daily(ctx, "2026-12-08")
	if d1.ID != d2.ID || d1.Title != "2026-12-08 Tuesday" || d1.DailyDate == nil {
		t.Fatalf("daily: %+v %+v", d1, d2)
	}
	if _, err := svc.Clip(ctx, ClipInput{URL: "javascript:alert(1)"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad clip url: %v", err)
	}
	clip, err := svc.Clip(ctx, ClipInput{URL: "https://kubernetes.io/docs/concepts/", Title: "Concepts | Kubernetes [docs]", Selection: "Pods are\nthe smallest unit"})
	if err != nil || clip.Title != "Concepts - Kubernetes (docs)" || !strings.Contains(clip.Body, "> the smallest unit") || clip.SourceURL == "" {
		t.Fatalf("clip: %+v %v", clip, err)
	}
	if _, err := svc.UpdatePage(ctx, clip.ID, PageInput{Published: &yes}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("clip published: %v", err)
	}
	// Moving a published article out of the knowledge base unpublishes it.
	inbox := clip.SpaceID
	if moved, err := svc.UpdatePage(ctx, reset.ID, PageInput{SpaceID: &inbox}); err != nil || moved.PublishedAt != nil {
		t.Fatalf("moved to clips still published: %+v %v", moved, err)
	}
	if _, err := svc.UpdatePage(ctx, reset.ID, PageInput{SpaceID: &notes, Published: &yes}); err != nil {
		t.Fatal(err)
	}
	art, err := svc.FromTicket(ctx, 7, notes)
	if err != nil || art.Title != "Disk full on (prod) db" || !strings.Contains(art.Body, "> no space left") || !strings.Contains(art.Body, "> Rotated WAL") {
		t.Fatalf("article: %+v %v", art, err)
	}

	// Share links: public render is sanitised and private links become plain text.
	svc.UpdatePage(ctx, rb.ID, PageInput{Body: sp("# Restart API\n\nSee [[K8s]] and [[ticket:7]].\n\n<script>alert(1)</script>\n\n- [x] done item")})
	if _, err := svc.CreateShare(ctx, rb.ID, 365); !errors.Is(err, ErrInvalid) {
		t.Fatalf("share > 90 days: %v", err)
	}
	link, err := svc.CreateShare(ctx, rb.ID, 7)
	if err != nil || !strings.HasPrefix(link.URL, "https://desk.example/s/") {
		t.Fatalf("share: %+v %v", link, err)
	}
	token := strings.TrimPrefix(link.URL, "https://desk.example/s/")
	get := func(tok string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/s/"+tok, nil)
		req.SetPathValue("token", tok)
		rec := httptest.NewRecorder()
		svc.ServeShare(rec, req)
		return rec
	}
	rec := get(token)
	body := rec.Body.String()
	if rec.Code != 200 || !strings.Contains(body, "<h1>Restart API</h1>") || strings.Contains(body, "<script>alert") ||
		!strings.Contains(body, "See K8s and Ticket 7.") || strings.Contains(body, "/kb/") || !strings.Contains(body, `type="checkbox"`) {
		t.Fatalf("public page: %d\n%s", rec.Code, body)
	}
	if !strings.Contains(rec.Header().Get("Content-Security-Policy"), "default-src 'none'") {
		t.Fatal("share CSP missing")
	}
	if rec := get(token + "x"); rec.Code != 404 {
		t.Fatalf("wrong token: %d", rec.Code)
	}
	shares, _ := svc.Shares(ctx, rb.ID)
	if len(shares) != 1 || shares[0].Views != 1 || shares[0].URL != "" {
		t.Fatalf("share list: %+v", shares)
	}
	clock = clock.AddDate(0, 0, 8)
	if rec := get(token); rec.Code != 404 {
		t.Fatalf("expired link served: %d", rec.Code)
	}
	clock = clock.AddDate(0, 0, -8)
	svc.RevokeShare(ctx, shares[0].ID)
	if rec := get(token); rec.Code != 404 {
		t.Fatalf("revoked link served: %d", rec.Code)
	}

	// Search with prefix matching.
	res, err := svc.Search(ctx, "rotat", 5)
	if err != nil || len(res) != 1 || res[0].ID != art.ID {
		t.Fatalf("search: %+v %v", res, err)
	}

	// Delete removes the subtree.
	if n, err := svc.DeletePage(ctx, k8s.ID); err != nil || n != 2 {
		t.Fatalf("delete subtree: %d %v", n, err)
	}
	if hd, _ := svc.Detail(ctx, helm.ID); len(hd.Backlinks) != 0 {
		t.Fatal("deleted page still listed as backlink")
	}
}
