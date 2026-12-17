package helpdesk

import (
	"context"
	"net/http"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Archive: resolved and closed tickets are put away, by hand or on their own
// some days after closing (Settings › Archive). Archived tickets leave every
// list, count and view but Archive; reports, search and a contact's history
// keep them. They are read only until someone unarchives them, and a new
// email on one brings it back (the customer's mail reopens it as usual).

// ErrArchived refuses work on an archived ticket.
var ErrArchived = httpx.NewError(http.StatusConflict, "archived", "This ticket is archived. Unarchive it to change it.")

// archivable: closed work, still on the shelf of live tickets.
const archivableSQL = `status IN ('resolved','closed') AND archived_at IS NULL AND deleted_at IS NULL`

// archiveBatch bounds one automatic run, so a first run on a big workspace
// does not hold a long transaction.
const archiveBatch = 500

// ArchiveResult says how many tickets moved and how many were left out
// (still open, already archived or in Trash).
type ArchiveResult struct {
	Changed int `json:"changed"`
	Skipped int `json:"skipped"`
}

// ArchiveTickets archives the resolved and closed ones among ids.
func (s *Service) ArchiveTickets(ctx context.Context, ids []int64) (ArchiveResult, error) {
	ids, err := s.inScope(ctx, ids)
	if err != nil {
		return ArchiveResult{}, err
	}
	var moved []int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE tickets SET archived_at = $2, archived_by = nullif($3::bigint, 0)
			WHERE id = ANY($1) AND `+archivableSQL+` RETURNING id`, ids, s.now(), access.User(ctx))
		if err != nil {
			return err
		}
		if moved, err = pgx.CollectRows(rows, pgx.RowTo[int64]); err != nil {
			return err
		}
		for _, id := range moved {
			if err := activity.Record(ctx, tx, "ticket", id, "archived", nil); err != nil {
				return err
			}
		}
		return nil
	})
	return ArchiveResult{Changed: len(moved), Skipped: len(ids) - len(moved)}, err
}

// UnarchiveTickets brings tickets back from the Archive, as they were.
func (s *Service) UnarchiveTickets(ctx context.Context, ids []int64) (ArchiveResult, error) {
	ids, err := s.inScope(ctx, ids)
	if err != nil {
		return ArchiveResult{}, err
	}
	var back []int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE tickets SET archived_at = NULL, archived_by = NULL
			WHERE id = ANY($1) AND archived_at IS NOT NULL AND deleted_at IS NULL RETURNING id`, ids)
		if err != nil {
			return err
		}
		if back, err = pgx.CollectRows(rows, pgx.RowTo[int64]); err != nil {
			return err
		}
		for _, id := range back {
			if err := activity.Record(ctx, tx, "ticket", id, "unarchived", nil); err != nil {
				return err
			}
		}
		return nil
	})
	return ArchiveResult{Changed: len(back), Skipped: len(ids) - len(back)}, err
}

// unarchiveForMail takes a ticket out of the Archive when mail arrives on it.
func unarchiveForMail(ctx context.Context, tx pgx.Tx, id int64) error {
	tag, err := tx.Exec(ctx, `UPDATE tickets SET archived_at = NULL, archived_by = NULL WHERE id=$1 AND archived_at IS NOT NULL`, id)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	return activity.Record(ctx, tx, "ticket", id, "unarchived", map[string]any{"by_mail": true})
}

// archiveDueSQL: resolved or closed for at least $1 days ($2 = now).
const archiveDueSQL = archivableSQL + ` AND coalesce(status_changed_at, updated_at) < $2::timestamptz - make_interval(days => $1)`

// ArchiveDue counts the tickets an auto-archive after days would put away now.
func (s *Service) ArchiveDue(ctx context.Context, days int) (int, error) {
	if days <= 0 {
		return 0, nil
	}
	var n int
	err := s.DB.QueryRow(ctx, `SELECT count(*) FROM tickets WHERE `+archiveDueSQL+` AND ($3::bigint[] IS NULL OR project_id = ANY($3))`, days, s.now(), scopeArg(ctx)).Scan(&n)
	return n, err
}

// AutoArchive archives tickets closed for longer than the workspace setting.
func (s *Service) AutoArchive(ctx context.Context) (int, error) {
	if s.Settings == nil {
		return 0, nil
	}
	days := s.Settings.ArchiveAfter(ctx)
	if days <= 0 {
		return 0, nil
	}
	total := 0
	for {
		var n int
		err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `UPDATE tickets SET archived_at = $2 WHERE id IN (
				SELECT id FROM tickets WHERE `+archiveDueSQL+` ORDER BY id LIMIT `+strconv.Itoa(archiveBatch)+` FOR UPDATE SKIP LOCKED) RETURNING id`, days, s.now())
			if err != nil {
				return err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
			if err != nil {
				return err
			}
			for _, id := range ids {
				if err := activity.Record(ctx, tx, "ticket", id, "archived", map[string]any{"auto": true, "days": days}); err != nil {
					return err
				}
			}
			n = len(ids)
			return nil
		})
		total += n
		if err != nil || n < archiveBatch {
			return total, err
		}
	}
}

func (h *Handler) archiveAction(f func(*Service, context.Context, []int64) (ArchiveResult, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var in TrashInput
		if err := httpx.Decode(w, r, &in); err != nil {
			fail(w, r, err)
			return
		}
		in.IDs = slices.Compact(slices.Sorted(slices.Values(in.IDs)))
		res, err := f(h.Svc, r.Context(), in.IDs)
		if err != nil {
			fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, res)
	}
}

// archiveDue previews an auto-archive delay: how many tickets it would put
// away on its next run.
func (h *Handler) archiveDue(w http.ResponseWriter, r *http.Request) {
	days, err := strconv.Atoi(r.URL.Query().Get("days"))
	if err != nil || days < 0 || days > 3650 {
		fail(w, r, badRequest("days must be a number of days"))
		return
	}
	n, err := h.Svc.ArchiveDue(r.Context(), days)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"tickets": n})
}
