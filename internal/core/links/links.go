// Package links connects any two records (ticket <-> issue <-> page <-> contact)
// and lists a record's links with resolved labels.
package links

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Link struct {
	ID        int64     `json:"id"`
	Kind      string    `json:"kind"`
	Type      string    `json:"type"` // the other side
	EntityID  int64     `json:"entity_id"`
	Label     string    `json:"label"`
	Href      string    `json:"href"`
	CreatedAt time.Time `json:"created_at"`
}

type Service struct {
	DB       *pgxpool.Pool
	Entities entity.Registry
}

type DBTX interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// Add creates a link (idempotent). Usable inside a caller's transaction.
func Add(ctx context.Context, db DBTX, srcType string, srcID int64, dstType string, dstID int64, kind string) error {
	_, err := db.Exec(ctx, `INSERT INTO links (src_type, src_id, dst_type, dst_id, kind) VALUES ($1,$2,$3,$4,$5)
		ON CONFLICT DO NOTHING`, srcType, srcID, dstType, dstID, kind)
	return err
}

// For lists links in both directions, skipping records that no longer exist.
func (s *Service) For(ctx context.Context, typ string, id int64) ([]Link, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT id, kind, dst_type, dst_id, created_at FROM links WHERE src_type=$1 AND src_id=$2
		UNION ALL
		SELECT id, kind, src_type, src_id, created_at FROM links WHERE dst_type=$1 AND dst_id=$2
		ORDER BY created_at`, typ, id)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Link, error) {
		var l Link
		err := r.Scan(&l.ID, &l.Kind, &l.Type, &l.EntityID, &l.CreatedAt)
		return l, err
	})
	if err != nil {
		return nil, err
	}
	out := make([]Link, 0, len(items))
	for _, l := range items {
		if ok, err := s.visible(ctx, l.Type, l.EntityID); err != nil {
			return nil, err
		} else if !ok {
			continue // outside the person's modules or scope
		}
		label, href, err := s.Entities.Resolve(ctx, l.Type, l.EntityID)
		if errors.Is(err, entity.ErrNotFound) || errors.Is(err, entity.ErrUnknownType) {
			continue // dangling (record deleted, or its feature removed)
		}
		if err != nil {
			return nil, err
		}
		l.Label, l.Href = label, href
		out = append(out, l)
	}
	return out, nil
}

type Handler struct{ Svc *Service }

func (h *Handler) Routes(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/links", wrap(h.list))
	mux.HandleFunc("POST /api/links", wrap(h.create))
	mux.HandleFunc("DELETE /api/links/{id}", wrap(h.delete))
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.URL.Query().Get("id"), 10, 64)
	items, err := h.Svc.For(r.Context(), r.URL.Query().Get("type"), id)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SrcType string `json:"src_type"`
		SrcID   int64  `json:"src_id"`
		DstType string `json:"dst_type"`
		DstID   int64  `json:"dst_id"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	for _, e := range [][2]any{{in.SrcType, in.SrcID}, {in.DstType, in.DstID}} {
		if _, _, err := h.Svc.Entities.Resolve(r.Context(), e[0].(string), e[1].(int64)); err != nil {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid", err.Error()))
			return
		}
	}
	// Both ends must be things the person can open.
	for _, e := range [][2]any{{in.SrcType, in.SrcID}, {in.DstType, in.DstID}} {
		if ok, err := h.Svc.visible(r.Context(), e[0].(string), e[1].(int64)); err != nil || !ok {
			if err == nil {
				err = httpx.ErrNotFound
			}
			httpx.Fail(w, r, err)
			return
		}
	}
	if in.SrcType == in.DstType && in.SrcID == in.DstID {
		httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid", "A record cannot link to itself."))
		return
	}
	if err := Add(r.Context(), h.Svc.DB, in.SrcType, in.SrcID, in.DstType, in.DstID, "related"); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	_ = activity.Record(r.Context(), h.Svc.DB, in.SrcType, in.SrcID, "linked", map[string]any{"to": in.DstType, "id": in.DstID})
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	// Only someone who can open both ends may remove a link.
	var st, dt string
	var sid, did int64
	if err := h.Svc.DB.QueryRow(r.Context(), `SELECT src_type, src_id, dst_type, dst_id FROM links WHERE id=$1`, id).Scan(&st, &sid, &dt, &did); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			err = httpx.ErrNotFound
		}
		httpx.Fail(w, r, err)
		return
	}
	for _, e := range [][2]any{{st, sid}, {dt, did}} {
		if ok, err := h.Svc.visible(r.Context(), e[0].(string), e[1].(int64)); err != nil || !ok {
			if err == nil {
				err = httpx.ErrNotFound
			}
			httpx.Fail(w, r, err)
			return
		}
	}
	tag, err := h.Svc.DB.Exec(r.Context(), `DELETE FROM links WHERE id=$1`, id)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// visible applies module access and item scopes to the far end of a link, so
// a link never reveals a ticket, task or page the person cannot open.
func (s *Service) visible(ctx context.Context, typ string, id int64) (bool, error) {
	if typ == "page" {
		// Private journal pages show only to their writer, admins included.
		var owner *int64
		err := s.DB.QueryRow(ctx, `SELECT owner_id FROM pages WHERE id=$1`, id).Scan(&owner)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return false, err
		}
		if owner != nil && *owner != access.User(ctx) {
			return false, nil
		}
	}
	sc := access.From(ctx)
	if sc == nil {
		return true, nil
	}
	var module, sql string
	switch typ {
	case "ticket":
		module, sql = access.Tickets, `SELECT coalesce(project_id, 0) FROM tickets WHERE id=$1`
	case "issue":
		module, sql = access.Boards, `SELECT project_id FROM issues WHERE id=$1`
	case "page":
		module, sql = access.KB, `SELECT CASE WHEN s.kind = 'journal' THEN -1 ELSE s.id END FROM pages p JOIN spaces s ON s.id = p.space_id WHERE p.id=$1`
	case "drawing":
		return sc.Can("canvas"), nil
	case "contact", "company", "application":
		return sc.Can("contacts"), nil
	default:
		return true, nil
	}
	if !sc.Can(module) {
		return false, nil
	}
	var ref int64
	if err := s.DB.QueryRow(ctx, sql, id).Scan(&ref); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return true, nil // dangling: Resolve drops it
		}
		return false, err
	}
	if ref == -1 {
		return sc.Can("journal"), nil
	}
	return sc.Allows(module, ref), nil
}
