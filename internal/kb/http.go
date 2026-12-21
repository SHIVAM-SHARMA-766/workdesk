package kb

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Handler struct{ Svc *Service }

func (h *Handler) Routes(mux *http.ServeMux) {
	r := func(p string, f http.HandlerFunc) { mux.HandleFunc(p, auth.Require(f)) }
	r("GET /api/kb/spaces", h.spaces)
	r("POST /api/kb/spaces", h.createSpace)
	r("PATCH /api/kb/spaces/{id}", h.updateSpace)
	r("DELETE /api/kb/spaces/{id}", h.deleteSpace)
	r("GET /api/kb/spaces/{id}/tree", h.tree)
	r("GET /api/kb/templates", h.templates)
	r("GET /api/kb/overview", h.overview)
	r("POST /api/kb/pages", h.createPage)
	r("GET /api/kb/articles", h.articles)
	r("GET /api/kb/pages/{id}", h.page)
	r("GET /api/kb/pages/by-title", h.byTitle)
	r("PATCH /api/kb/pages/{id}", h.updatePage)
	r("DELETE /api/kb/pages/{id}", h.deletePage)
	r("GET /api/kb/pages/{id}/versions", h.versions)
	r("GET /api/kb/pages/{id}/versions/{vid}", h.version)
	r("POST /api/kb/pages/{id}/versions/{vid}/restore", h.restore)
	r("GET /api/kb/pages/{id}/shares", h.shares)
	r("POST /api/kb/pages/{id}/shares", h.createShare)
	r("DELETE /api/kb/shares/{id}", h.revokeShare)
	r("GET /api/kb/daily", h.daily)
	r("POST /api/kb/clip", h.clip)
	r("POST /api/tickets/{id}/article", h.fromTicket)
	r("POST /api/kb/pages/{id}/assets", h.uploadAsset)
	r("GET /api/kb/pages/{id}/assets", h.listAssets)
	r("GET /api/kb/assets/{id}", h.getAsset)
	r("PUT /api/kb/pages/{id}/public", h.makePublic)
	r("DELETE /api/kb/pages/{id}/public", h.makePrivate)
	h.Svc.publicRoutes(mux)
	// Public, read-only, token-gated.
	mux.HandleFunc("GET /s/{token}", h.Svc.ServeShare)
	mux.HandleFunc("GET /s/{token}/a/{aid}", h.Svc.ServeShareAsset)
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		err = httpx.ErrNotFound
	case errors.Is(err, ErrInvalid):
		err = httpx.NewError(http.StatusBadRequest, "invalid", err.Error())
	case errors.Is(err, ErrConflict):
		err = httpx.NewError(http.StatusConflict, "conflict", err.Error())
	}
	httpx.Fail(w, r, err)
}

func id(r *http.Request, name string) (int64, error) {
	v, err := strconv.ParseInt(r.PathValue(name), 10, 64)
	if err != nil || v <= 0 {
		return 0, pgx.ErrNoRows
	}
	return v, nil
}

func reply(w http.ResponseWriter, r *http.Request, status int, v any, err error) {
	if err != nil {
		fail(w, r, err)
		return
	}
	if v == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	httpx.JSON(w, status, v)
}

func decode[T any](w http.ResponseWriter, r *http.Request) (T, bool) {
	var in T
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return in, false
	}
	return in, true
}

func (h *Handler) spaces(w http.ResponseWriter, r *http.Request) {
	sp, err := h.Svc.Spaces(r.Context())
	reply(w, r, http.StatusOK, map[string]any{"items": sp}, err)
}

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	o, err := h.Svc.Overview(r.Context())
	reply(w, r, http.StatusOK, o, err)
}

func (h *Handler) createSpace(w http.ResponseWriter, r *http.Request) {
	if in, ok := decode[SpaceInput](w, r); ok {
		sp, err := h.Svc.CreateSpace(r.Context(), in)
		reply(w, r, http.StatusCreated, sp, err)
	}
}

func (h *Handler) updateSpace(w http.ResponseWriter, r *http.Request) {
	sid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if in, ok := decode[SpaceInput](w, r); ok {
		sp, err := h.Svc.UpdateSpace(r.Context(), sid, in)
		reply(w, r, http.StatusOK, sp, err)
	}
}

func (h *Handler) deleteSpace(w http.ResponseWriter, r *http.Request) {
	sid, err := id(r, "id")
	if err == nil {
		err = h.Svc.DeleteSpace(r.Context(), sid)
	}
	reply(w, r, http.StatusNoContent, nil, err)
}

func (h *Handler) tree(w http.ResponseWriter, r *http.Request) {
	sid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	t, err := h.Svc.Tree(r.Context(), sid)
	reply(w, r, http.StatusOK, map[string]any{"items": t}, err)
}

func (h *Handler) templates(w http.ResponseWriter, r *http.Request) {
	httpx.JSON(w, http.StatusOK, map[string]any{"items": templates})
}

func (h *Handler) createPage(w http.ResponseWriter, r *http.Request) {
	if in, ok := decode[PageInput](w, r); ok {
		p, err := h.Svc.CreatePage(r.Context(), in)
		reply(w, r, http.StatusCreated, p, err)
	}
}

func (h *Handler) articles(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 300 {
		q = q[:300]
	}
	limit := 8
	if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 && n <= 50 {
		limit = n
	}
	items, err := h.Svc.Articles(r.Context(), q, r.URL.Query().Get("suggest") == "1", limit)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) page(w http.ResponseWriter, r *http.Request) {
	pid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	d, err := h.Svc.Detail(r.Context(), pid)
	reply(w, r, http.StatusOK, d, err)
}

func (h *Handler) byTitle(w http.ResponseWriter, r *http.Request) {
	p, err := h.Svc.PageByTitle(r.Context(), r.URL.Query().Get("title"))
	reply(w, r, http.StatusOK, map[string]any{"id": p.ID, "title": p.Title}, err)
}

func (h *Handler) updatePage(w http.ResponseWriter, r *http.Request) {
	pid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if in, ok := decode[PageInput](w, r); ok {
		p, err := h.Svc.UpdatePage(r.Context(), pid, in)
		reply(w, r, http.StatusOK, p, err)
	}
}

func (h *Handler) deletePage(w http.ResponseWriter, r *http.Request) {
	pid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	n, err := h.Svc.DeletePage(r.Context(), pid)
	reply(w, r, http.StatusOK, map[string]int{"deleted": n}, err)
}

func (h *Handler) versions(w http.ResponseWriter, r *http.Request) {
	pid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	v, err := h.Svc.Versions(r.Context(), pid)
	reply(w, r, http.StatusOK, map[string]any{"items": v}, err)
}

func (h *Handler) version(w http.ResponseWriter, r *http.Request) {
	pid, err1 := id(r, "id")
	vid, err2 := id(r, "vid")
	if err := errors.Join(err1, err2); err != nil {
		fail(w, r, pgx.ErrNoRows)
		return
	}
	v, err := h.Svc.VersionBody(r.Context(), pid, vid)
	reply(w, r, http.StatusOK, v, err)
}

func (h *Handler) restore(w http.ResponseWriter, r *http.Request) {
	pid, err1 := id(r, "id")
	vid, err2 := id(r, "vid")
	if err := errors.Join(err1, err2); err != nil {
		fail(w, r, pgx.ErrNoRows)
		return
	}
	p, err := h.Svc.Restore(r.Context(), pid, vid)
	reply(w, r, http.StatusOK, p, err)
}

func (h *Handler) shares(w http.ResponseWriter, r *http.Request) {
	pid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	s, err := h.Svc.Shares(r.Context(), pid)
	reply(w, r, http.StatusOK, map[string]any{"items": s}, err)
}

func (h *Handler) createShare(w http.ResponseWriter, r *http.Request) {
	pid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if in, ok := decode[struct {
		Days int `json:"days"`
	}](w, r); ok {
		l, err := h.Svc.CreateShare(r.Context(), pid, in.Days)
		reply(w, r, http.StatusCreated, l, err)
	}
}

func (h *Handler) revokeShare(w http.ResponseWriter, r *http.Request) {
	sid, err := id(r, "id")
	if err == nil {
		err = h.Svc.RevokeShare(r.Context(), sid)
	}
	reply(w, r, http.StatusNoContent, nil, err)
}

func (h *Handler) daily(w http.ResponseWriter, r *http.Request) {
	p, err := h.Svc.Daily(r.Context(), r.URL.Query().Get("date"))
	reply(w, r, http.StatusOK, p, err)
}

func (h *Handler) clip(w http.ResponseWriter, r *http.Request) {
	if in, ok := decode[ClipInput](w, r); ok {
		p, err := h.Svc.Clip(r.Context(), in)
		reply(w, r, http.StatusCreated, p, err)
	}
}

func (h *Handler) fromTicket(w http.ResponseWriter, r *http.Request) {
	tid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if in, ok := decode[struct {
		SpaceID int64 `json:"space_id"`
	}](w, r); ok {
		p, err := h.Svc.FromTicket(r.Context(), tid, in.SpaceID)
		reply(w, r, http.StatusCreated, p, err)
	}
}
