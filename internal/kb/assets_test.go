package kb

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func pngBytes(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	img.Set(1, 1, color.RGBA{R: 255, A: 255})
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestPageAssets(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "kbassets")
	clock := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	svc := &Service{DB: pool, Files: &files.Store{Dir: t.TempDir()}, PublicURL: "https://desk.example", Now: func() time.Time { return clock }}
	spaces, _ := svc.Spaces(ctx)
	notes := spaces[0].ID
	pageA, _ := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Runbook")})
	pageB, _ := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Secret notes")})
	img := pngBytes(t)

	// Type checks: declared type must be an allowed image and match the bytes.
	if _, err := svc.PutAsset(ctx, pageA.ID, "image/svg+xml", "x.svg", strings.NewReader("<svg/>")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("svg accepted: %v", err)
	}
	if _, err := svc.PutAsset(ctx, pageA.ID, "image/png", "fake.png", strings.NewReader("<html><script>alert(1)</script>")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("html posing as png accepted: %v", err)
	}
	if _, err := svc.PutAsset(ctx, pageA.ID, "image/jpeg", "x.jpg", bytes.NewReader(img)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("png declared as jpeg accepted: %v", err)
	}
	if _, err := svc.PutAsset(ctx, 99999, "image/png", "x.png", bytes.NewReader(img)); err == nil {
		t.Fatal("asset on missing page accepted")
	}

	a, err := svc.PutAsset(ctx, pageA.ID, "image/png", "  diagram\x00/one.png ", bytes.NewReader(img))
	if err != nil || a.URL != "/api/kb/assets/"+strconv.FormatInt(a.ID, 10) || a.Name != "diagramone.png" || a.Size != int64(len(img)) {
		t.Fatalf("put: %+v %v", a, err)
	}
	b, _ := svc.PutAsset(ctx, pageB.ID, "image/png", "b.png", bytes.NewReader(img))
	if list, _ := svc.Assets(ctx, pageA.ID); len(list) != 1 || list[0].ID != a.ID {
		t.Fatalf("list: %+v", list)
	}

	// Authenticated serving: inline image, inert headers.
	h := &Handler{Svc: svc}
	req := httptest.NewRequest("GET", a.URL, nil)
	req.SetPathValue("id", strconv.FormatInt(a.ID, 10))
	rec := httptest.NewRecorder()
	h.getAsset(rec, req)
	if rec.Code != 200 || rec.Header().Get("Content-Type") != "image/png" || rec.Header().Get("X-Content-Type-Options") != "nosniff" ||
		!strings.Contains(rec.Header().Get("Content-Security-Policy"), "sandbox") || !bytes.Equal(rec.Body.Bytes(), img) {
		t.Fatalf("serve: %d %v", rec.Code, rec.Header())
	}

	// Shared page: image links are rewritten to the share URL, which serves only this page's assets.
	body := "Diagram:\n\n![arch](" + a.URL + ")\n"
	cur, _ := svc.Page(ctx, pageA.ID)
	if _, err := svc.UpdatePage(ctx, pageA.ID, PageInput{Body: &body, Version: cur.Version}); err != nil {
		t.Fatal(err)
	}
	link, _ := svc.CreateShare(ctx, pageA.ID, 7)
	token := strings.TrimPrefix(link.URL, "https://desk.example/s/")
	page := httptest.NewRecorder()
	preq := httptest.NewRequest("GET", "/s/"+token, nil)
	preq.SetPathValue("token", token)
	svc.ServeShare(page, preq)
	want := `src="/s/` + token + `/a/` + strconv.FormatInt(a.ID, 10) + `"`
	if !strings.Contains(page.Body.String(), want) || strings.Contains(page.Body.String(), "/api/kb/assets/") {
		t.Fatalf("share body not rewritten: %s", page.Body.String())
	}
	shareGet := func(tok string, aid int64) int {
		r := httptest.NewRequest("GET", "/s/"+tok+"/a/x", nil)
		r.SetPathValue("token", tok)
		r.SetPathValue("aid", strconv.FormatInt(aid, 10))
		w := httptest.NewRecorder()
		svc.ServeShareAsset(w, r)
		return w.Code
	}
	if c := shareGet(token, a.ID); c != http.StatusOK {
		t.Fatalf("own asset via share: %d", c)
	}
	if c := shareGet(token, b.ID); c != http.StatusNotFound {
		t.Fatalf("other page's asset leaked via share: %d", c)
	}
	if c := shareGet(strings.Repeat("x", 32), a.ID); c != http.StatusNotFound {
		t.Fatalf("bad token served asset: %d", c)
	}
	_ = svc.RevokeShare(ctx, link.ID)
	if c := shareGet(token, a.ID); c != http.StatusNotFound {
		t.Fatalf("revoked link served asset: %d", c)
	}

	// Raw upload gate.
	up := httptest.NewRequest("POST", "/api/kb/pages/1/assets", nil)
	up.Header.Set("Content-Type", "image/png")
	if !IsRawUpload(up) {
		t.Fatal("upload endpoint not allowed as raw")
	}
	up.Header.Set("Content-Type", "text/html")
	if IsRawUpload(up) {
		t.Fatal("html allowed as raw upload")
	}
	other := httptest.NewRequest("POST", "/api/kb/pages/1", nil)
	other.Header.Set("Content-Type", "image/png")
	if IsRawUpload(other) {
		t.Fatal("non-asset kb path allowed as raw upload")
	}

	// Deleting a page removes its asset rows.
	if _, err := svc.DeletePage(ctx, pageA.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.asset(ctx, a.ID, 0); err == nil {
		t.Fatal("asset row survived page delete")
	}
}
