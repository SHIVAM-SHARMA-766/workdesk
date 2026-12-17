package helpdesk

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Trash: deleting a ticket moves it to Trash, out of every list, count,
// report, search and background job. Anyone who can work on it can restore
// it there; an admin can delete it for good, and Trash empties itself after
// trashDays. Deleting for good removes the conversation, attachments (unless
// something else still uses the same file), tags, time, links, history and
// notifications, and remembers the mail's Message-IDs so a mailbox resync
// does not bring the ticket back.

const (
	trashDays    = 30
	trashDaysSQL = "30" // the same, for SQL text
)

// ErrTrashed refuses work on a ticket in Trash.
var ErrTrashed = httpx.NewError(http.StatusConflict, "trashed", "This ticket is in Trash. Restore it to change it.")

// TrashInput names the tickets to move.
type TrashInput struct {
	IDs []int64 `json:"ids"`
}

// TrashResult says how many tickets moved.
type TrashResult struct {
	Changed int `json:"changed"`
}

// inScope keeps the tickets the person may work on (all, for admins).
func (s *Service) inScope(ctx context.Context, ids []int64) ([]int64, error) {
	if len(ids) == 0 || len(ids) > 500 {
		return nil, badRequest("Pick 1–500 tickets.")
	}
	lim, limited := access.LimitFor(ctx, access.Tickets)
	if !limited {
		return ids, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT id FROM tickets WHERE id = ANY($1) AND project_id = ANY($2)`, ids, lim)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[int64])
}

// TrashTickets moves tickets to Trash.
func (s *Service) TrashTickets(ctx context.Context, ids []int64) (int, error) {
	ids, err := s.inScope(ctx, ids)
	if err != nil {
		return 0, err
	}
	n := 0
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE tickets SET deleted_at = $2, deleted_by = nullif($3::bigint, 0)
			WHERE id = ANY($1) AND deleted_at IS NULL RETURNING id`, ids, s.now(), access.User(ctx))
		if err != nil {
			return err
		}
		moved, err := pgx.CollectRows(rows, pgx.RowTo[int64])
		if err != nil {
			return err
		}
		for _, id := range moved {
			if err := activity.Record(ctx, tx, "ticket", id, "trashed", nil); err != nil {
				return err
			}
		}
		n = len(moved)
		return nil
	})
	return n, err
}

// RestoreTickets takes tickets out of Trash, as they were.
func (s *Service) RestoreTickets(ctx context.Context, ids []int64) (int, error) {
	ids, err := s.inScope(ctx, ids)
	if err != nil {
		return 0, err
	}
	n := 0
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE tickets SET deleted_at = NULL, deleted_by = NULL
			WHERE id = ANY($1) AND deleted_at IS NOT NULL RETURNING id`, ids)
		if err != nil {
			return err
		}
		back, err := pgx.CollectRows(rows, pgx.RowTo[int64])
		if err != nil {
			return err
		}
		for _, id := range back {
			if err := activity.Record(ctx, tx, "ticket", id, "restored_from_trash", nil); err != nil {
				return err
			}
		}
		n = len(back)
		return nil
	})
	return n, err
}

// PurgeTickets deletes tickets for good; only tickets already in Trash go.
func (s *Service) PurgeTickets(ctx context.Context, ids []int64) (int, error) {
	ids, err := s.inScope(ctx, ids)
	if err != nil {
		return 0, err
	}
	return s.purge(ctx, `id = ANY($1)`, ids, false)
}

// EmptyTrash deletes everything in Trash (that the person can see) for good.
func (s *Service) EmptyTrash(ctx context.Context) (int, error) {
	total := 0
	for {
		n, err := s.purge(ctx, `$1::bigint[] IS NULL OR project_id = ANY($1)`, scopeArg(ctx), false)
		total += n
		if err != nil || n < purgeBatch {
			return total, err
		}
	}
}

// PurgeExpired deletes tickets that have been in Trash for trashDays.
func (s *Service) PurgeExpired(ctx context.Context) (int, error) {
	return s.purge(ctx, `deleted_at < $1::timestamptz - make_interval(days => `+trashDaysSQL+`)`, s.now(), true)
}

const purgeBatch = 200

// purge deletes up to purgeBatch tickets in Trash matching where ($1 = arg).
func (s *Service) purge(ctx context.Context, where string, arg any, auto bool) (int, error) {
	var ids []int64
	var sums []string
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM tickets WHERE deleted_at IS NOT NULL AND (`+where+`)
			ORDER BY id LIMIT `+strconv.Itoa(purgeBatch)+` FOR UPDATE`, arg)
		if err != nil {
			return err
		}
		if ids, err = pgx.CollectRows(rows, pgx.RowTo[int64]); err != nil || len(ids) == 0 {
			return err
		}
		rows, err = tx.Query(ctx, `SELECT DISTINCT a.file_sha256 FROM attachments a JOIN messages m ON m.id = a.message_id
			WHERE m.ticket_id = ANY($1)`, ids)
		if err != nil {
			return err
		}
		if sums, err = pgx.CollectRows(rows, pgx.RowTo[string]); err != nil {
			return err
		}
		hrefs := make([]string, len(ids))
		for i, id := range ids {
			hrefs[i] = fmt.Sprintf("/tickets/%d", id)
		}
		for _, q := range []string{
			// A resync of the mailbox must not bring the mail back.
			`INSERT INTO forgotten_messages (mailbox_id, message_id)
				SELECT mailbox_id, message_id FROM messages WHERE ticket_id = ANY($1) AND mailbox_id IS NOT NULL AND message_id <> ''
				ON CONFLICT DO NOTHING`,
			`DELETE FROM entity_tags WHERE entity_type = 'ticket' AND entity_id = ANY($1)`,
			`DELETE FROM time_entries WHERE entity_type = 'ticket' AND entity_id = ANY($1)`,
			`DELETE FROM links WHERE (src_type = 'ticket' AND src_id = ANY($1)) OR (dst_type = 'ticket' AND dst_id = ANY($1))`,
			`DELETE FROM activity WHERE entity_type = 'ticket' AND entity_id = ANY($1)`,
			`DELETE FROM tickets WHERE id = ANY($1)`,
		} {
			if _, err := tx.Exec(ctx, q, ids); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM notifications WHERE split_part(split_part(href, '?', 1), '#', 1) = ANY($1)`, hrefs); err != nil {
			return err
		}
		// One line per ticket stays in the audit log, without its content.
		for _, id := range ids {
			if err := activity.Record(ctx, tx, "ticket", id, "deleted_forever", map[string]any{"name": fmt.Sprintf("#%d", id), "auto": auto}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil || len(ids) == 0 {
		return 0, err
	}
	if _, err := s.Files.Prune(ctx, s.DB, sums); err != nil {
		// The tickets are gone; a file left on disk is only space.
		slog.Warn("prune ticket files", "err", err)
	}
	return len(ids), nil
}

// --- HTTP ---

func (h *Handler) trashAction(f func(*Service, context.Context, []int64) (int, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var in TrashInput
		if err := httpx.Decode(w, r, &in); err != nil {
			fail(w, r, err)
			return
		}
		in.IDs = slices.Compact(slices.Sorted(slices.Values(in.IDs)))
		n, err := f(h.Svc, r.Context(), in.IDs)
		if err != nil {
			fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, TrashResult{Changed: n})
	}
}

func (h *Handler) emptyTrash(w http.ResponseWriter, r *http.Request) {
	n, err := h.Svc.EmptyTrash(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, TrashResult{Changed: n})
}
