package kb

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// MaxAsset caps one pasted or uploaded image. Phone photos are resized in
// the browser first, so real uploads stay far below this.
const MaxAsset = 10 << 20

var assetTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true}

type Asset struct {
	ID       int64  `json:"id"`
	PageID   int64  `json:"page_id"`
	MimeType string `json:"mime_type"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	URL      string `json:"url"`
}

func assetURL(id int64) string { return "/api/kb/assets/" + strconv.FormatInt(id, 10) }

// IsRawUpload lets image bodies through the JSON-only middleware for the
// asset upload endpoint (and nothing else in kb).
func IsRawUpload(r *http.Request) bool {
	if r.Method != http.MethodPost || !strings.HasPrefix(r.URL.Path, "/api/kb/pages/") || !strings.HasSuffix(r.URL.Path, "/assets") {
		return false
	}
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return assetTypes[mt]
}

// PutAsset stores an image for a page. The declared type must match what the
// bytes actually are, so an HTML file can never be served as an "image".
func (s *Service) PutAsset(ctx context.Context, pageID int64, declared, name string, body io.Reader) (Asset, error) {
	if s.Files == nil {
		return Asset{}, errors.New("file store not configured")
	}
	if !assetTypes[declared] {
		return Asset{}, invalid("only PNG, JPEG, GIF and WebP images can be added")
	}
	if _, err := s.Page(ctx, pageID); err != nil {
		return Asset{}, err
	}
	br := bufio.NewReaderSize(body, 512)
	head, _ := br.Peek(512)
	if len(head) == 0 {
		return Asset{}, invalid("empty file")
	}
	if sniffed := http.DetectContentType(head); sniffed != declared {
		return Asset{}, invalid("file content is %s, not %s", sniffed, declared)
	}
	sum, size, err := s.Files.Put(ctx, s.DB, br, MaxAsset)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) || strings.Contains(err.Error(), "exceeds") {
			return Asset{}, invalid("images can be at most %d MB", MaxAsset>>20)
		}
		return Asset{}, err
	}
	a := Asset{PageID: pageID, MimeType: declared, Name: cleanName(name), Size: size}
	err = s.DB.QueryRow(ctx, `INSERT INTO page_assets (page_id, file_sha256, mime_type, name, size) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
		pageID, sum, declared, a.Name, size).Scan(&a.ID)
	a.URL = assetURL(a.ID)
	return a, err
}

func cleanName(n string) string {
	n = strings.Map(func(r rune) rune {
		if r < 32 || r == '/' || r == '\\' {
			return -1
		}
		return r
	}, strings.TrimSpace(n))
	if r := []rune(n); len(r) > 120 {
		n = string(r[:120])
	}
	return n
}

// asset returns the stored hash and type, optionally only if it belongs to pageID.
func (s *Service) asset(ctx context.Context, id, pageID int64) (sha, mt string, err error) {
	q := `SELECT file_sha256, mime_type FROM page_assets WHERE id=$1`
	args := []any{id}
	if pageID > 0 {
		q += ` AND page_id=$2`
		args = append(args, pageID)
	}
	err = s.DB.QueryRow(ctx, q, args...).Scan(&sha, &mt)
	return sha, mt, err
}

func (s *Service) Assets(ctx context.Context, pageID int64) ([]Asset, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, page_id, mime_type, name, size, '' FROM page_assets WHERE page_id=$1 ORDER BY id`, pageID)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Asset])
	for i := range out {
		out[i].URL = assetURL(out[i].ID)
	}
	if out == nil {
		out = []Asset{}
	}
	return out, err
}

// serveAsset sends image bytes inline (they are shown in <img>) but inert:
// nosniff plus a sandboxing CSP in case one is opened directly.
func (s *Service) serveAsset(w http.ResponseWriter, r *http.Request, sha, mt string) {
	f, err := s.Files.Open(sha)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", mt)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	_, _ = io.Copy(w, f)
}

var assetRe = regexp.MustCompile(`/api/kb/assets/(\d+)`)

// publicAssets points a shared page's image links at the share URL, which
// serves only that page's own assets.
func publicAssets(body, token string) string {
	return assetRe.ReplaceAllString(body, fmt.Sprintf("/s/%s/a/$1", token))
}

func (h *Handler) uploadAsset(w http.ResponseWriter, r *http.Request) {
	pageID, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	name := r.Header.Get("X-Filename")
	if dec, err := url.PathUnescape(name); err == nil {
		name = dec
	}
	a, err := h.Svc.PutAsset(r.Context(), pageID, mt, name, http.MaxBytesReader(w, r.Body, MaxAsset+1))
	reply(w, r, http.StatusCreated, a, err)
}

func (h *Handler) listAssets(w http.ResponseWriter, r *http.Request) {
	pageID, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	items, err := h.Svc.Assets(r.Context(), pageID)
	reply(w, r, http.StatusOK, map[string]any{"items": items}, err)
}

func (h *Handler) getAsset(w http.ResponseWriter, r *http.Request) {
	aid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	sha, mt, err := h.Svc.asset(r.Context(), aid, 0)
	if err != nil {
		fail(w, r, err)
		return
	}
	h.Svc.serveAsset(w, r, sha, mt)
}
