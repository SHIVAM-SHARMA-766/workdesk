package canvas

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Handler struct{ Svc *Service }

func (h *Handler) Routes(mux *http.ServeMux) {
	r := func(p string, f http.HandlerFunc) { mux.HandleFunc(p, auth.Require(f)) }
	r("GET /api/drawings", h.list)
	r("POST /api/drawings", h.create)
	r("GET /api/drawings/{id}", h.get)
	r("PATCH /api/drawings/{id}", h.update)
	r("DELETE /api/drawings/{id}", h.delete)
	r("POST /api/drawings/{id}/pages", h.addPage)
	r("GET /api/drawing-pages/{id}", h.page)
	r("PATCH /api/drawing-pages/{id}", h.updatePage)
	r("DELETE /api/drawing-pages/{id}", h.deletePage)
	r("GET /api/drawing-pages/{id}/versions", h.versions)
	r("GET /api/drawing-pages/{id}/versions/{vid}", h.version)
	r("GET /api/drawings/{id}/files", h.fileIDs)
	r("PUT /api/drawings/{id}/files/{fid}", h.putFile)
	r("GET /api/drawings/{id}/files/{fid}", h.getFile)
	r("PUT /api/drawings/{id}/thumbnail", h.putThumb)
	r("GET /api/drawings/{id}/thumbnail", h.getThumb)
}

// The raw-upload paths that RequireJSON lets through (image bodies, still
// guarded by the X-Workdesk CSRF header).
func IsRawUpload(r *http.Request) bool {
	if r.Method != http.MethodPut {
		return false
	}
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return imageTypes[mt] && len(r.URL.Path) > len("/api/drawings/") && r.URL.Path[:len("/api/drawings/")] == "/api/drawings/"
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

func pid(r *http.Request, name string) (int64, error) {
	v, err := strconv.ParseInt(r.PathValue(name), 10, 64)
	if err != nil || v <= 0 {
		return 0, pgx.ErrNoRows
	}
	return v, nil
}

func out(w http.ResponseWriter, r *http.Request, status int, v any, err error) {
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

// decodeBig reads a JSON body up to 12 MB (scenes are larger than the default limit).
func decodeBig(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 12<<20)
	if err := httpx.DecodeLimit(w, r, dst, 12<<20); err != nil {
		fail(w, r, err)
		return false
	}
	return true
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	d, err := h.Svc.List(r.Context(), r.URL.Query().Get("q"))
	out(w, r, http.StatusOK, map[string]any{"items": d}, err)
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var in DrawingInput
	if decodeBig(w, r, &in) {
		d, err := h.Svc.Create(r.Context(), in)
		out(w, r, http.StatusCreated, d, err)
	}
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	d, err := h.Svc.Get(r.Context(), id)
	out(w, r, http.StatusOK, d, err)
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in DrawingInput
	if decodeBig(w, r, &in) {
		d, err := h.Svc.Update(r.Context(), id, in)
		out(w, r, http.StatusOK, d, err)
	}
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err == nil {
		err = h.Svc.Delete(r.Context(), id)
	}
	out(w, r, http.StatusNoContent, nil, err)
}

func (h *Handler) addPage(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in PageInput
	if decodeBig(w, r, &in) {
		p, err := h.Svc.AddPage(r.Context(), id, in)
		out(w, r, http.StatusCreated, p, err)
	}
}

func (h *Handler) page(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	p, err := h.Svc.Page(r.Context(), id)
	out(w, r, http.StatusOK, p, err)
}

func (h *Handler) updatePage(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in PageInput
	if decodeBig(w, r, &in) {
		// Finish the save even if the tab closes mid-request.
		ctx := context.WithoutCancel(r.Context())
		m, err := h.Svc.UpdatePage(ctx, id, in)
		out(w, r, http.StatusOK, m, err)
	}
}

func (h *Handler) deletePage(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err == nil {
		err = h.Svc.DeletePage(r.Context(), id)
	}
	out(w, r, http.StatusNoContent, nil, err)
}

func (h *Handler) versions(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	v, err := h.Svc.Versions(r.Context(), id)
	out(w, r, http.StatusOK, map[string]any{"items": v}, err)
}

func (h *Handler) version(w http.ResponseWriter, r *http.Request) {
	id, err1 := pid(r, "id")
	vid, err2 := pid(r, "vid")
	if errors.Join(err1, err2) != nil {
		fail(w, r, pgx.ErrNoRows)
		return
	}
	v, err := h.Svc.VersionScene(r.Context(), id, vid)
	out(w, r, http.StatusOK, v, err)
}

func (h *Handler) fileIDs(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	ids, err := h.Svc.FileIDs(r.Context(), id)
	out(w, r, http.StatusOK, map[string]any{"items": ids}, err)
}

func (h *Handler) putFile(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	err = h.Svc.PutFile(r.Context(), id, r.PathValue("fid"), mt, http.MaxBytesReader(w, r.Body, maxImage+1))
	out(w, r, http.StatusNoContent, nil, err)
}

// serveBlob sends stored bytes with headers that keep them inert in our
// origin (an uploaded SVG must never run script if opened directly).
func (h *Handler) serveBlob(w http.ResponseWriter, r *http.Request, sha, ctype string) {
	f, err := h.Svc.Files.Open(sha)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	w.Header().Set("Content-Disposition", "attachment")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	_, _ = io.Copy(w, f)
}

func (h *Handler) getFile(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	sha, mt, err := h.Svc.File(r.Context(), id, r.PathValue("fid"))
	if err != nil {
		fail(w, r, err)
		return
	}
	h.serveBlob(w, r, sha, mt)
}

func (h *Handler) putThumb(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "image/png" {
		fail(w, r, invalid("thumbnail must be PNG"))
		return
	}
	page, _ := strconv.ParseInt(r.URL.Query().Get("page"), 10, 64)
	version, _ := strconv.Atoi(r.URL.Query().Get("version"))
	err = h.Svc.PutThumb(r.Context(), id, page, version, http.MaxBytesReader(w, r.Body, maxThumb+1))
	out(w, r, http.StatusNoContent, nil, err)
}

func (h *Handler) getThumb(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	sha, err := h.Svc.Thumb(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	// Thumbnails are shown in <img>, so they must not be "attachment".
	f, err := h.Svc.Files.Open(sha)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", "private, no-cache")
	_, _ = io.Copy(w, f)
}

// Search implements search.Searcher over titles and element text.
func (s *Service) Search(ctx context.Context, q string, limit int) ([]search.Result, error) {
	rows, err := s.DB.Query(ctx, `SELECT d.id, d.title,
		coalesce((SELECT left(p.text, 20000) FROM drawing_pages p WHERE p.drawing_id = d.id AND p.text ILIKE '%' || $1 || '%' ORDER BY p.position LIMIT 1), ''),
		d.updated_at, (SELECT count(*) FROM drawing_pages p WHERE p.drawing_id = d.id),
		CASE WHEN d.title ILIKE $1 || '%' THEN 1.0 WHEN d.title ILIKE '%' || $1 || '%' THEN 0.6 ELSE 0.3 END
		FROM drawings d WHERE d.title ILIKE '%' || $1 || '%'
		   OR EXISTS (SELECT 1 FROM drawing_pages p WHERE p.drawing_id = d.id AND p.text ILIKE '%' || $1 || '%')
		ORDER BY 6 DESC, d.updated_at DESC LIMIT $2`, q, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		var at time.Time
		var pages int
		err := r.Scan(&res.ID, &res.Title, &res.Snippet, &at, &pages, &res.Rank)
		res.Type = "drawing"
		res.At = &at
		if pages > 1 {
			res.Meta = fmt.Sprintf("%d pages", pages)
		}
		res.Snippet = search.Snippet(res.Snippet, q, 160)
		res.Href = fmt.Sprintf("/canvas/%d", res.ID)
		return res, err
	})
}
