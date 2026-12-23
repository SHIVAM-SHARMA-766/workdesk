// Package server wires modules into one HTTP handler.
package server

import (
	"context"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/boards"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/canvas"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/export"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/settings"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/tags"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/timetrack"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/webhooks"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/crm"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/kb"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/metrics"
)

var Version = "dev"

type Deps struct {
	Cfg  *config.Config
	DB   *pgxpool.Pool
	Auth *auth.Service
	// Helpdesk is optional so auth-only tests can run without it.
	Helpdesk *helpdesk.Service
	Runner   *helpdesk.Runner
	Boards   *boards.Service
	Time     *timetrack.Service
	Links    *links.Service
	KB       *kb.Service
	Canvas   *canvas.Service
	CRM      *crm.Service
	Search   map[string]search.Searcher
	// Export makes full data exports (optional in tests).
	Export *export.Service
	// Webhooks (optional in tests).
	Webhooks *webhooks.Service
	// Mailer sends invitations and resets; defaults to the helpdesk's system mailbox.
	Mailer auth.Mailer
	Web    fs.FS // built SPA; nil in API-only mode
}

func New(d Deps) http.Handler {
	mux := http.NewServeMux()
	authH := auth.NewHandler(d.Auth, d.Cfg.SecureCookies)

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := d.DB.Ping(ctx); err != nil {
			httpx.JSON(w, http.StatusServiceUnavailable, map[string]string{"status": "db_down"})
			return
		}
		httpx.JSON(w, http.StatusOK, map[string]string{"status": "ok", "version": Version})
	})
	// Metrics are for the local scraper only; Caddy also refuses /metrics from outside.
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		if ip := httpx.ClientIP(r.Context()); !ip.IsLoopback() {
			http.NotFound(w, r)
			return
		}
		metrics.Handler().ServeHTTP(w, r)
	})

	authH.Routes(mux)
	settingsStore := &settings.Store{DB: d.DB}
	if d.Helpdesk != nil {
		settingsStore.Files = d.Helpdesk.Files
	}
	authH.PublicURL = d.Cfg.PublicURL
	authH.OrgName = settingsStore.OrgName
	authH.Location = settingsStore.Location
	switch {
	case d.Mailer != nil:
		authH.Mailer = d.Mailer
	case d.Helpdesk != nil:
		authH.Mailer = d.Helpdesk
	}
	authH.TeamRoutes(mux)

	tagsH := &tags.Handler{DB: d.DB}
	mux.HandleFunc("GET /api/tags", auth.Require(tagsH.List))
	mux.HandleFunc("POST /api/tags", auth.Require(tagsH.Create))
	mux.HandleFunc("PATCH /api/tags/{id}", auth.Require(tagsH.Update))
	mux.HandleFunc("DELETE /api/tags/{id}", auth.Require(tagsH.Delete))

	(&notify.Handler{DB: d.DB, IsAdmin: func(r *http.Request) bool {
		s := auth.FromContext(r.Context())
		return s != nil && s.User.IsAdmin()
	}}).Routes(mux, auth.Require)

	actH := &activity.Handler{DB: d.DB, Viewer: func(r *http.Request) (int64, bool) {
		s := auth.FromContext(r.Context())
		return s.UserID, s.User.IsAdmin()
	}}
	mux.HandleFunc("GET /api/activity", auth.Require(actH.List))
	mux.HandleFunc("GET /api/audit", auth.Require(actH.Audit))
	mux.HandleFunc("GET /api/audit/facets", auth.Require(actH.AuditFacets))
	mux.HandleFunc("GET /api/audit/export", auth.Require(actH.AuditExport))
	if d.Export != nil {
		d.Export.Routes(mux, auth.Require)
	}
	if d.Webhooks != nil {
		d.Webhooks.Routes(mux, auth.RequireAdmin)
	}

	settingsStore.Routes(mux, auth.Require)

	if d.Helpdesk != nil {
		(&helpdesk.Handler{Svc: d.Helpdesk, Runner: d.Runner}).Routes(mux)
	}
	if d.Boards != nil {
		(&boards.Handler{Svc: d.Boards}).Routes(mux)
	}
	if d.Time != nil {
		(&timetrack.Handler{Svc: d.Time}).Routes(mux, auth.Require)
	}
	if d.Links != nil {
		(&links.Handler{Svc: d.Links}).Routes(mux, auth.Require)
	}
	if d.KB != nil {
		(&kb.Handler{Svc: d.KB}).Routes(mux)
	}
	if d.Canvas != nil {
		(&canvas.Handler{Svc: d.Canvas}).Routes(mux)
	}
	if d.CRM != nil {
		(&crm.Handler{Svc: d.CRM}).Routes(mux)
	}
	httpx.RawUploadAllowed = func(r *http.Request) bool {
		return settings.IsLogoUpload(r) || (d.Canvas != nil && canvas.IsRawUpload(r)) || (d.KB != nil && kb.IsRawUpload(r)) || (d.Boards != nil && boards.IsRawUpload(r))
	}
	if d.Search != nil {
		module := map[string]string{"ticket": "tickets", "issue": "boards", "page": "kb", "drawing": "canvas", "crm": "contacts"}
		(&search.Handler{Searchers: d.Search, Allowed: func(r *http.Request, key string) bool {
			s := auth.FromContext(r.Context())
			m, ok := module[key]
			return s != nil && (!ok || s.User.Can(m))
		}}).Routes(mux, auth.Require)
	}

	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		httpx.Fail(w, r, httpx.ErrNotFound)
	})
	if d.Web != nil {
		mux.Handle("/", spa(d.Web))
	}

	// Gate (roles and module access) runs innermost, after the session is known.
	return httpx.Chain(authH.Gate(mux),
		httpx.Base(d.Cfg.TrustedProxies),
		httpx.AllowIPs(d.Cfg.AllowedIPs),
		httpx.SecurityHeaders,
		authH.PublicLimit,
		httpx.RequireJSON,
		authH.Middleware,
	)
}

// spa serves static assets and falls back to index.html for client routes.
func spa(web fs.FS) http.Handler {
	files := http.FileServerFS(web)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p != "" {
			if f, err := web.Open(p); err == nil {
				st, _ := f.Stat()
				f.Close()
				if st != nil && !st.IsDir() {
					if strings.HasPrefix(p, "assets/") {
						w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
					}
					files.ServeHTTP(w, r)
					return
				}
			}
		}
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFileFS(w, r, web, "index.html")
	})
}
