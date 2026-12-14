// Package timetrack records time spent on tickets and issues: one running
// timer at a time, plus manual entries.
package timetrack

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Service struct {
	DB       *pgxpool.Pool
	Now      func() time.Time
	Entities entity.Registry // must contain "ticket" and "issue"
	// Loc is the workspace's time zone: a date like "2026-12-14" is that day there.
	Loc func(context.Context) *time.Location
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

type Entry struct {
	ID         int64      `json:"id"`
	EntityType string     `json:"entity_type"`
	EntityID   int64      `json:"entity_id"`
	StartedAt  time.Time  `json:"started_at"`
	EndedAt    *time.Time `json:"ended_at"`
	Minutes    int        `json:"minutes"`
	Note       string     `json:"note"`
	Label      string     `json:"label,omitempty"`
	Link       string     `json:"link,omitempty"`
}

var ErrInvalid = errors.New("invalid time entry")

const cols = `id, entity_type, entity_id, started_at, ended_at, note`

func (s *Service) scan(row pgx.Row) (Entry, error) {
	var e Entry
	err := row.Scan(&e.ID, &e.EntityType, &e.EntityID, &e.StartedAt, &e.EndedAt, &e.Note)
	if err != nil {
		return e, err
	}
	end := s.now()
	if e.EndedAt != nil {
		end = *e.EndedAt
	}
	e.Minutes = int(end.Sub(e.StartedAt).Round(time.Minute) / time.Minute)
	return e, nil
}

func (s *Service) resolve(ctx context.Context, typ string, id int64) (string, string, error) {
	if typ != "ticket" && typ != "issue" {
		return "", "", fmt.Errorf("%w: time can be logged on tickets and issues only", ErrInvalid)
	}
	l, u, err := s.Entities.Resolve(ctx, typ, id)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	return l, u, nil
}

// Start stops any running timer and starts a new one.
func (s *Service) Start(ctx context.Context, typ string, id int64) (*Entry, error) {
	if _, _, err := s.resolve(ctx, typ, id); err != nil {
		return nil, err
	}
	var e Entry
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		now := s.now()
		if _, err := tx.Exec(ctx, `UPDATE time_entries SET ended_at = GREATEST($1, started_at) WHERE ended_at IS NULL`, now); err != nil {
			return err
		}
		var err error
		e, err = s.scan(tx.QueryRow(ctx, `INSERT INTO time_entries (entity_type, entity_id, started_at) VALUES ($1,$2,$3) RETURNING `+cols, typ, id, now))
		if err != nil {
			return err
		}
		return activity.Record(ctx, tx, typ, id, "timer_started", nil)
	})
	return &e, err
}

// Stop ends the running timer, if any. Returns nil when nothing was running.
func (s *Service) Stop(ctx context.Context) (*Entry, error) {
	e, err := s.scan(s.DB.QueryRow(ctx, `UPDATE time_entries SET ended_at = GREATEST($1, started_at) WHERE ended_at IS NULL RETURNING `+cols, s.now()))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = activity.Record(ctx, s.DB, e.EntityType, e.EntityID, "time_logged", map[string]any{"minutes": e.Minutes})
	return &e, nil
}

func (s *Service) Running(ctx context.Context) (*Entry, error) {
	e, err := s.scan(s.DB.QueryRow(ctx, `SELECT `+cols+` FROM time_entries WHERE ended_at IS NULL`))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	e.Label, e.Link, _ = s.resolve(ctx, e.EntityType, e.EntityID)
	return &e, nil
}

type ManualInput struct {
	EntityType string `json:"entity_type"`
	EntityID   int64  `json:"entity_id"`
	Minutes    int    `json:"minutes"`
	On         string `json:"on"` // YYYY-MM-DD, default today
	Note       string `json:"note"`
}

// AddManual logs time after the fact, ending at 18:00 local on the given day
// (or now, for today).
func (s *Service) AddManual(ctx context.Context, in ManualInput) (*Entry, error) {
	if in.Minutes <= 0 || in.Minutes > 24*60 {
		return nil, fmt.Errorf("%w: minutes must be 1–1440", ErrInvalid)
	}
	if _, _, err := s.resolve(ctx, in.EntityType, in.EntityID); err != nil {
		return nil, err
	}
	end := s.now()
	if in.On != "" {
		loc := time.UTC
		if s.Loc != nil {
			loc = s.Loc(ctx)
		}
		d, err := time.ParseInLocation("2006-01-02", in.On, loc)
		if err != nil {
			return nil, fmt.Errorf("%w: bad date %q", ErrInvalid, in.On)
		}
		if y, m, dd := end.In(loc).Date(); d.Year() != y || d.Month() != m || d.Day() != dd {
			end = d.Add(18 * time.Hour)
		}
	}
	if end.After(s.now()) {
		return nil, fmt.Errorf("%w: date is in the future", ErrInvalid)
	}
	start := end.Add(-time.Duration(in.Minutes) * time.Minute)
	e, err := s.scan(s.DB.QueryRow(ctx, `INSERT INTO time_entries (entity_type, entity_id, started_at, ended_at, note)
		VALUES ($1,$2,$3,$4,$5) RETURNING `+cols, in.EntityType, in.EntityID, start, end, strings.TrimSpace(in.Note)))
	if err != nil {
		return nil, err
	}
	_ = activity.Record(ctx, s.DB, in.EntityType, in.EntityID, "time_logged", map[string]any{"minutes": e.Minutes, "manual": true})
	return &e, nil
}

func (s *Service) List(ctx context.Context, typ string, id int64) ([]Entry, int, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+cols+` FROM time_entries WHERE entity_type=$1 AND entity_id=$2 ORDER BY started_at DESC LIMIT 200`, typ, id)
	if err != nil {
		return nil, 0, err
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Entry, error) { return s.scan(r) })
	total := 0
	for _, e := range items {
		total += e.Minutes
	}
	if items == nil {
		items = []Entry{}
	}
	return items, total, err
}

// TotalsFor sums minutes per entity for a batch (used to decorate boards).
func (s *Service) TotalsFor(ctx context.Context, typ string, ids []int64) (map[int64]int, error) {
	out := map[int64]int{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT entity_id, sum(extract(epoch FROM coalesce(ended_at, $3) - started_at))::bigint / 60
		FROM time_entries WHERE entity_type=$1 AND entity_id = ANY($2) GROUP BY entity_id`, typ, ids, s.now())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, m int64
		if err := rows.Scan(&id, &m); err != nil {
			return nil, err
		}
		out[id] = int(m)
	}
	return out, rows.Err()
}

// --- HTTP ---

type Handler struct{ Svc *Service }

func fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrInvalid):
		err = httpx.NewError(http.StatusBadRequest, "invalid", err.Error())
	case errors.Is(err, pgx.ErrNoRows):
		err = httpx.ErrNotFound
	}
	httpx.Fail(w, r, err)
}

func (h *Handler) Routes(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/time/running", wrap(h.running))
	mux.HandleFunc("POST /api/time/start", wrap(h.start))
	mux.HandleFunc("POST /api/time/stop", wrap(h.stop))
	mux.HandleFunc("POST /api/time", wrap(h.manual))
	mux.HandleFunc("GET /api/time", wrap(h.list))
	mux.HandleFunc("DELETE /api/time/{id}", wrap(h.delete))
}

func (h *Handler) running(w http.ResponseWriter, r *http.Request) {
	e, err := h.Svc.Running(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"entry": e})
}

func (h *Handler) start(w http.ResponseWriter, r *http.Request) {
	var in struct {
		EntityType string `json:"entity_type"`
		EntityID   int64  `json:"entity_id"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	e, err := h.Svc.Start(r.Context(), in.EntityType, in.EntityID)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, e)
}

func (h *Handler) stop(w http.ResponseWriter, r *http.Request) {
	e, err := h.Svc.Stop(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"entry": e})
}

func (h *Handler) manual(w http.ResponseWriter, r *http.Request) {
	var in ManualInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	e, err := h.Svc.AddManual(r.Context(), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, e)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.URL.Query().Get("entity_id"), 10, 64)
	items, total, err := h.Svc.List(r.Context(), r.URL.Query().Get("entity_type"), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items, "total_minutes": total})
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		fail(w, r, httpx.ErrNotFound)
		return
	}
	tag, err := h.Svc.DB.Exec(r.Context(), `DELETE FROM time_entries WHERE id=$1`, id)
	if err != nil {
		fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		fail(w, r, httpx.ErrNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
