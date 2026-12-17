package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Related tickets: two tickets about the same thing (one customer's outage
// reported by three people, an invoice question that follows an order) are
// linked so whoever opens one sees the others. A link is one row in links,
// stored smaller id first so it can never exist twice; it shows on both
// tickets. Tickets in Trash, or outside the person's clients, do not show.

// relatedIDs lists the tickets linked to id, either direction.
const relatedIDs = `SELECT CASE WHEN src_id = $1 THEN dst_id ELSE src_id END AS other, created_at FROM links
	WHERE kind = 'related' AND src_type = 'ticket' AND dst_type = 'ticket' AND (src_id = $1 OR dst_id = $1)`

// RelatedTickets lists the tickets linked to a ticket, most recently linked first.
func (s *Service) RelatedTickets(ctx context.Context, id int64) ([]Ticket, error) {
	rows, err := s.DB.Query(ctx, ticketSelect+`, (`+relatedIDs+`) r
		WHERE t.id = r.other AND t.deleted_at IS NULL AND ($2::bigint[] IS NULL OR t.project_id = ANY($2))
		ORDER BY r.created_at DESC`, id, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Ticket{}
	for rows.Next() {
		t, err := scanTicket(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

var errSelfLink = badRequest("A ticket cannot be linked to itself.")

// LinkTickets links two tickets (nothing happens if they already are).
func (s *Service) LinkTickets(ctx context.Context, id, other int64) error {
	if id == other {
		return errSelfLink
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		subjects := map[int64]string{}
		for _, x := range []int64{id, other} {
			var subject string
			var project, merged *int64
			var trashed bool
			err := tx.QueryRow(ctx, `SELECT subject, project_id, merged_into_id, deleted_at IS NOT NULL FROM tickets WHERE id=$1`, x).
				Scan(&subject, &project, &merged, &trashed)
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && !ticketInScope(ctx, project)) {
				return badRequest(fmt.Sprintf("Ticket #%d not found.", x))
			}
			if err != nil {
				return err
			}
			if trashed {
				return badRequest(fmt.Sprintf("Ticket #%d is in Trash.", x))
			}
			if merged != nil {
				return badRequest(fmt.Sprintf("Ticket #%d was merged into #%d; link that one.", x, *merged))
			}
			subjects[x] = subject
		}
		lo, hi := min(id, other), max(id, other)
		tag, err := tx.Exec(ctx, `INSERT INTO links (src_type, src_id, dst_type, dst_id, kind)
			SELECT 'ticket', $1, 'ticket', $2, 'related'
			WHERE NOT EXISTS (SELECT 1 FROM links WHERE kind = 'related' AND src_type = 'ticket' AND dst_type = 'ticket'
				AND ((src_id = $1 AND dst_id = $2) OR (src_id = $2 AND dst_id = $1)))
			ON CONFLICT DO NOTHING`, lo, hi)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		for _, p := range [][2]int64{{id, other}, {other, id}} {
			if err := activity.Record(ctx, tx, "ticket", p[0], "ticket_linked", map[string]any{"ticket": p[1], "subject": subjects[p[1]]}); err != nil {
				return err
			}
		}
		return nil
	})
}

// UnlinkTickets removes the link between two tickets.
func (s *Service) UnlinkTickets(ctx context.Context, id, other int64) error {
	var project *int64
	if err := s.DB.QueryRow(ctx, `SELECT project_id FROM tickets WHERE id=$1`, other).Scan(&project); err != nil || !ticketInScope(ctx, project) {
		if err == nil || errors.Is(err, pgx.ErrNoRows) {
			return httpx.ErrNotFound
		}
		return err
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM links WHERE kind = 'related' AND src_type = 'ticket' AND dst_type = 'ticket'
			AND ((src_id = $1 AND dst_id = $2) OR (src_id = $2 AND dst_id = $1))`, id, other)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.ErrNotFound
		}
		for _, p := range [][2]int64{{id, other}, {other, id}} {
			if err := activity.Record(ctx, tx, "ticket", p[0], "ticket_unlinked", map[string]any{"ticket": p[1]}); err != nil {
				return err
			}
		}
		return nil
	})
}

// ticketInScope: the person may see a ticket of this client.
func ticketInScope(ctx context.Context, project *int64) bool {
	lim, limited := access.LimitFor(ctx, access.Tickets)
	return !limited || (project != nil && slices.Contains(lim, *project))
}

// --- HTTP ---

func (h *Handler) related(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	items, err := h.Svc.RelatedTickets(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) linkTicket(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in struct {
		TicketID int64 `json:"ticket_id"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.LinkTickets(r.Context(), id, in.TicketID); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) unlinkTicket(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	other, err := pathID(r, "other")
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.UnlinkTickets(r.Context(), id, other); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
