package auth

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Device is one signed-in browser of a person.
type Device struct {
	ID         int64     `json:"id"`
	UserAgent  string    `json:"user_agent"`
	IP         string    `json:"ip"`
	CreatedAt  time.Time `json:"created_at"`
	LastSeenAt time.Time `json:"last_seen_at"`
	Current    bool      `json:"current"`
}

// Devices lists the person's live sessions: this one first, then the last
// used. Half-finished sign-ins (no second factor yet) are left out.
func (s *Service) Devices(ctx context.Context, sess *Session) ([]Device, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, user_agent, coalesce(host(ip), ''), created_at, last_seen_at, id = $2 AS current
		FROM sessions WHERE user_id = $1 AND mfa_passed AND expires_at >= $3 AND last_seen_at >= $4
		ORDER BY current DESC, last_seen_at DESC, id DESC`, sess.UserID, sess.ID, s.now(), s.now().Add(-s.IdleTTL))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Device])
}

// SignOutDevice ends one of the person's other sessions.
func (s *Service) SignOutDevice(ctx context.Context, sess *Session, id int64) error {
	if id == sess.ID {
		return httpx.NewError(http.StatusBadRequest, "this_device", "This is the device you are using. Use Sign out instead.")
	}
	var ua string
	if err := s.DB.QueryRow(ctx, `DELETE FROM sessions WHERE id=$1 AND user_id=$2 RETURNING user_agent`, id, sess.UserID).Scan(&ua); err != nil {
		return err
	}
	_ = activity.Record(ctx, s.DB, "user", sess.UserID, "device_signed_out", map[string]any{"browser": ua})
	return nil
}

// SignOutOthers ends every session of the person but this one, half-finished
// sign-ins included.
func (s *Service) SignOutOthers(ctx context.Context, sess *Session) error {
	tag, err := s.DB.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1 AND id<>$2`, sess.UserID, sess.ID)
	if err == nil && tag.RowsAffected() > 0 {
		_ = activity.Record(ctx, s.DB, "user", sess.UserID, "logout_others", map[string]any{"devices": tag.RowsAffected()})
	}
	return err
}

func (h *Handler) devices(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.Devices(r.Context(), FromContext(r.Context()))
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) signOutDevice(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err == nil {
		err = h.Svc.SignOutDevice(r.Context(), FromContext(r.Context()), id)
	} else {
		err = pgx.ErrNoRows
	}
	if err == pgx.ErrNoRows {
		err = httpx.NewError(http.StatusNotFound, "not_found", "That device is already signed out.")
	}
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) signOutOthers(w http.ResponseWriter, r *http.Request) {
	if err := h.Svc.SignOutOthers(r.Context(), FromContext(r.Context())); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
