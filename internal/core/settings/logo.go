package settings

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"strings"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

const maxLogo = 512 << 10

// Raster formats only: an SVG can carry script, and the logo is public.
var logoTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/webp": true}

// IsLogoUpload lets the logo be sent as the raw image (not JSON).
func IsLogoUpload(r *http.Request) bool {
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return r.Method == http.MethodPut && r.URL.Path == "/api/settings/logo" && logoTypes[mt]
}

// putLogo stores the uploaded image (the body) as the company logo.
func (s *Store) putLogo(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxLogo+1))
	if err != nil || len(body) > maxLogo {
		httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_logo", "The logo must be at most 512 KB."))
		return
	}
	if !logoTypes[http.DetectContentType(body)] {
		httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_logo", "Use a PNG, JPEG or WebP image."))
		return
	}
	sha, _, err := s.Files.Put(r.Context(), s.DB, bytes.NewReader(body), maxLogo)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := s.setLogo(r, sha); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	s.handleGet(w, r)
}

func (s *Store) deleteLogo(w http.ResponseWriter, r *http.Request) {
	if err := s.setLogo(r, ""); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	s.handleGet(w, r)
}

func (s *Store) setLogo(r *http.Request, sha string) error {
	v, _ := json.Marshal(sha)
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO app_settings (key, value) VALUES ('logo', $1)
		ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, v); err != nil {
		return err
	}
	action := "logo_changed"
	if sha == "" {
		action = "logo_removed"
	}
	return activity.Record(r.Context(), s.DB, "settings", 0, action, map[string]any{"key": "logo"})
}

// Branding is what pages without a session may show.
type Branding struct {
	OrgName string `json:"org_name"`
	Logo    string `json:"logo"` // file id, "" when none; also a cache key
}

func (s *Store) branding(w http.ResponseWriter, r *http.Request) {
	st, err := s.Get(r.Context())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	httpx.JSON(w, http.StatusOK, Branding{OrgName: strings.TrimSpace(st.OrgName), Logo: st.Logo})
}

func (s *Store) logo(w http.ResponseWriter, r *http.Request) {
	st, err := s.Get(r.Context())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if st.Logo == "" || s.Files == nil {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	f, err := s.Files.Open(st.Logo)
	if err != nil {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	defer f.Close()
	head := make([]byte, 512)
	n, _ := io.ReadFull(f, head)
	ct := http.DetectContentType(head[:n])
	if !logoTypes[ct] {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	// The URL carries ?v=<file id>, so a new logo is a new URL.
	if r.URL.Query().Get("v") == st.Logo {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	_, _ = io.Copy(w, f)
}
