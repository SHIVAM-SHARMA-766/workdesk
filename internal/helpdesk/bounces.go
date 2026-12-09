package helpdesk

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// BouncedAddress is an address mail could not be delivered to.
type BouncedAddress struct {
	Email    string    `json:"email"`
	Reason   string    `json:"reason"`
	Status   string    `json:"status"`
	Bounces  int       `json:"bounces"`
	LastAt   time.Time `json:"last_at"`
	TicketID *int64    `json:"ticket_id"`
}

// recordBounce flags the addresses of a permanent failure. A later bounce
// on a cleared address flags it again.
func recordBounce(ctx context.Context, tx pgx.Tx, b *Bounce, ticketID int64, at time.Time) error {
	if b == nil || !b.Permanent {
		return nil
	}
	var tid *int64
	if ticketID != 0 {
		tid = &ticketID
	}
	for _, e := range b.Recipients {
		if _, err := tx.Exec(ctx, `INSERT INTO bounced_addresses (email, reason, status, first_at, last_at, ticket_id)
			VALUES ($1, $2, $3, $4, $4, $5)
			ON CONFLICT (email) DO UPDATE SET reason=EXCLUDED.reason, status=EXCLUDED.status, last_at=EXCLUDED.last_at,
				ticket_id=coalesce(EXCLUDED.ticket_id, bounced_addresses.ticket_id),
				bounces = bounced_addresses.bounces + 1, cleared_at=NULL, cleared_by=NULL`,
			strings.ToLower(e), b.Reason, b.Status, at, tid); err != nil {
			return err
		}
	}
	return nil
}

const bounceCols = `email, reason, status, bounces, last_at, ticket_id`

func scanBounce(r pgx.Row) (BouncedAddress, error) {
	var b BouncedAddress
	err := r.Scan(&b.Email, &b.Reason, &b.Status, &b.Bounces, &b.LastAt, &b.TicketID)
	return b, err
}

// bouncedOne returns the flag on an address, or nil.
func (s *Service) bouncedOne(ctx context.Context, email string) (*BouncedAddress, error) {
	b, err := scanBounce(s.DB.QueryRow(ctx, `SELECT `+bounceCols+` FROM bounced_addresses WHERE email=lower($1) AND cleared_at IS NULL`, email))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &b, nil
}

// Bounced lists the flagged addresses among those given.
func (s *Service) Bounced(ctx context.Context, emails []string) ([]BouncedAddress, error) {
	low := make([]string, 0, len(emails))
	for _, e := range emails {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" {
			low = append(low, e)
		}
	}
	out := []BouncedAddress{}
	if len(low) == 0 {
		return out, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT `+bounceCols+` FROM bounced_addresses WHERE email = ANY($1) AND cleared_at IS NULL ORDER BY email`, low)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (BouncedAddress, error) { return scanBounce(r) })
	if items == nil {
		items = out
	}
	return items, err
}

// ClearBounce marks an address as fixed (kept for history).
func (s *Service) ClearBounce(ctx context.Context, email string) error {
	uid := access.User(ctx)
	var by *int64
	if uid != 0 {
		by = &uid
	}
	tag, err := s.DB.Exec(ctx, `UPDATE bounced_addresses SET cleared_at=now(), cleared_by=$2 WHERE email=lower($1) AND cleared_at IS NULL`, email, by)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpx.ErrNotFound
	}
	return activity.Record(ctx, s.DB, "bounce", 0, "cleared", map[string]any{"email": strings.ToLower(email)})
}

func (h *Handler) listBounces(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.Bounced(r.Context(), strings.Split(r.URL.Query().Get("emails"), ","))
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) clearBounce(w http.ResponseWriter, r *http.Request) {
	if err := h.Svc.ClearBounce(r.Context(), r.PathValue("email")); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) listNotices(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.NoticeTemplates(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items, "vars": templateVars})
}

func (h *Handler) updateNotice(w http.ResponseWriter, r *http.Request) {
	var in NoticeInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.UpdateNotice(r.Context(), r.PathValue("event"), in); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
