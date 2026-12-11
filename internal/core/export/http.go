package export

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

var (
	errAdminOnly = httpx.NewError(http.StatusForbidden, "admin_only", "Only admins can see data exports.")
	errOwnerOnly = httpx.NewError(http.StatusForbidden, "owner_only", "Only the workspace owner can export all data.")
	errRunning   = httpx.NewError(http.StatusConflict, "export_running", "An export is already running. Wait for it to finish.")
	errNotFound  = httpx.NewError(http.StatusNotFound, "not_found", "That export does not exist.")
	errNotReady  = httpx.NewError(http.StatusConflict, "not_ready", "That export is not ready to download, or it has expired.")
	errLowDisk   = httpx.NewError(http.StatusInsufficientStorage, "low_disk", "The server does not have enough free disk space for this export. Leave out files, or free some space.")
)

// Routes registers the export API. Admins may look; only the owner acts.
func (s *Service) Routes(mux *http.ServeMux, require func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/data-exports", require(s.list))
	mux.HandleFunc("POST /api/data-exports", require(s.start))
	mux.HandleFunc("GET /api/data-exports/{id}", require(s.get))
	mux.HandleFunc("DELETE /api/data-exports/{id}", require(s.del))
	mux.HandleFunc("GET /api/data-exports/{id}/download", require(s.download))
}

func role(r *http.Request) (admin, owner bool) {
	sess := auth.FromContext(r.Context())
	if sess == nil {
		return false, false
	}
	return sess.User.IsAdmin(), sess.User.Role == auth.RoleOwner
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrRunning):
		err = errRunning
	case errors.Is(err, ErrNotFound):
		err = errNotFound
	case errors.Is(err, ErrNotReady):
		err = errNotReady
	case errors.Is(err, ErrLowDisk):
		err = errLowDisk
	}
	httpx.Fail(w, r, err)
}

func pathID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	return id, err == nil && id > 0
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	admin, owner := role(r)
	if !admin {
		httpx.Fail(w, r, errAdminOnly)
		return
	}
	items, err := s.List(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	est, err := s.Estimate(r.Context(), access.User(r.Context()))
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"items": items, "estimate": est, "owner": owner, "left_out": LeftOut,
		"retention_days": int(Retention / (24 * time.Hour)),
		"needs_bytes":    map[string]int64{"with_files": needed(est, true), "without_files": needed(est, false)},
	})
}

func (s *Service) get(w http.ResponseWriter, r *http.Request) {
	if admin, _ := role(r); !admin {
		httpx.Fail(w, r, errAdminOnly)
		return
	}
	id, ok := pathID(r)
	if !ok {
		fail(w, r, ErrNotFound)
		return
	}
	j, err := s.Get(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, j)
}

func (s *Service) start(w http.ResponseWriter, r *http.Request) {
	if _, owner := role(r); !owner {
		httpx.Fail(w, r, errOwnerOnly)
		return
	}
	var in struct {
		IncludeFiles bool `json:"include_files"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	j, err := s.Start(r.Context(), access.User(r.Context()), in.IncludeFiles)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, j)
}

func (s *Service) del(w http.ResponseWriter, r *http.Request) {
	if _, owner := role(r); !owner {
		httpx.Fail(w, r, errOwnerOnly)
		return
	}
	id, ok := pathID(r)
	if !ok {
		fail(w, r, ErrNotFound)
		return
	}
	if err := s.Delete(r.Context(), id); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// download serves the zip; ranges let a broken download resume. Only a
// request from the start counts as a download.
func (s *Service) download(w http.ResponseWriter, r *http.Request) {
	if _, owner := role(r); !owner {
		httpx.Fail(w, r, errOwnerOnly)
		return
	}
	id, ok := pathID(r)
	if !ok {
		fail(w, r, ErrNotFound)
		return
	}
	f, j, err := s.Open(context.WithoutCancel(r.Context()), id, r.Header.Get("Range") == "")
	if err != nil {
		fail(w, r, err)
		return
	}
	defer f.Close()
	// A large export takes longer than the server's write timeout.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	name := "workdesk-export-" + j.CreatedAt.UTC().Format("2006-01-02") + "-" + strconv.FormatInt(j.ID, 10) + ".zip"
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, "", j.CreatedAt, f)
}
