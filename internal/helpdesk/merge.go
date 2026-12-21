package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"slices"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// MaxMerge caps how many tickets go into one in a single merge.
const MaxMerge = 20

type MergeInput struct {
	IDs []int64 `json:"ids"` // the tickets merged into the primary (the path id)
	// AddCc copies the other requesters on replies from the primary.
	AddCc bool `json:"add_cc"`
}

type MergeResult struct {
	Ticket   Ticket   `json:"ticket"`
	Merged   []int64  `json:"merged"`
	Messages int      `json:"messages"` // conversation items moved
	CcAdded  []string `json:"cc_added"`
}

// ErrMerged is returned for work on a ticket that was merged into another.
type ErrMerged struct{ Into int64 }

func (e *ErrMerged) Error() string {
	return fmt.Sprintf("this ticket was merged into #%d; work on that ticket instead", e.Into)
}

// notMerged refuses changes to a merged ticket.
func notMerged(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, id int64) error {
	var into *int64
	if err := q.QueryRow(ctx, `SELECT merged_into_id FROM tickets WHERE id=$1`, id).Scan(&into); err != nil {
		return err
	}
	if into != nil {
		return &ErrMerged{Into: *into}
	}
	return nil
}

// Merge moves the conversations of in.IDs into ticket primary: messages
// (with attachments), time, links, tags and the requesters as Cc when asked.
// The merged tickets are closed and point at the primary; it cannot be
// undone. Rules, SLA notices and customer emails do not run.
func (s *Service) Merge(ctx context.Context, primary int64, in MergeInput) (*MergeResult, error) {
	ids := []int64{}
	for _, id := range in.IDs {
		if id != primary && id > 0 && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil, badRequestf("Choose at least one other ticket to merge.")
	}
	if len(ids) > MaxMerge {
		return nil, badRequestf("At most %d tickets can be merged at once.", MaxMerge)
	}
	res := &MergeResult{Merged: ids, CcAdded: []string{}}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		// Lock in id order so two merges can't deadlock.
		all := append([]int64{primary}, ids...)
		sort.Slice(all, func(i, j int) bool { return all[i] < all[j] })
		type row struct {
			id                   int64
			subject, req, status string
			project              *int64
			merged               *int64
			cc                   []string
			trashed, archived    bool
		}
		rows, err := tx.Query(ctx, `SELECT id, subject, lower(requester_email), status, project_id, merged_into_id, cc_emails, deleted_at IS NOT NULL, archived_at IS NOT NULL
			FROM tickets WHERE id = ANY($1) ORDER BY id FOR UPDATE`, all)
		if err != nil {
			return err
		}
		got := map[int64]row{}
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.id, &r.subject, &r.req, &r.status, &r.project, &r.merged, &r.cc, &r.trashed, &r.archived); err != nil {
				rows.Close()
				return err
			}
			// Outside the person's ticket projects counts as missing.
			if r.project != nil && !access.AllowsIn(ctx, access.Tickets, *r.project) {
				continue
			}
			if r.project == nil {
				if _, limited := access.LimitFor(ctx, access.Tickets); limited {
					continue
				}
			}
			got[r.id] = r
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		p, ok := got[primary]
		if !ok {
			return pgx.ErrNoRows
		}
		if p.merged != nil {
			return &ErrMerged{Into: *p.merged}
		}
		if p.trashed {
			return ErrTrashed
		}
		if p.archived {
			return ErrArchived
		}
		for _, id := range ids {
			r, ok := got[id]
			if !ok {
				return badRequestf("Ticket #%d not found.", id)
			}
			if r.merged != nil {
				return badRequestf("Ticket #%d was already merged into #%d.", id, *r.merged)
			}
			if r.trashed {
				return badRequestf("Ticket #%d is in Trash. Restore it first.", id)
			}
			if r.archived {
				return badRequestf("Ticket #%d is archived. Unarchive it first.", id)
			}
		}

		// The conversation, time and work move to the primary.
		tag, err := tx.Exec(ctx, `UPDATE messages SET merged_from_id = coalesce(merged_from_id, ticket_id), ticket_id=$1 WHERE ticket_id = ANY($2)`, primary, ids)
		if err != nil {
			return err
		}
		res.Messages = int(tag.RowsAffected())
		if _, err := tx.Exec(ctx, `UPDATE time_entries SET entity_id=$1 WHERE entity_type='ticket' AND entity_id = ANY($2)`, primary, ids); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO entity_tags (tag_id, entity_type, entity_id)
			SELECT DISTINCT tag_id, 'ticket', $1::bigint FROM entity_tags WHERE entity_type='ticket' AND entity_id = ANY($2)
			ON CONFLICT DO NOTHING`, primary, ids); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO ticket_watchers (ticket_id, user_id, added_by, created_at)
			SELECT DISTINCT ON (user_id) $1::bigint, user_id, added_by, created_at FROM ticket_watchers WHERE ticket_id = ANY($2)
			ORDER BY user_id, created_at ON CONFLICT DO NOTHING`, primary, ids); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM ticket_watchers WHERE ticket_id = ANY($1)`, ids); err != nil {
			return err
		}
		// Links (tasks, pages, contacts) follow, skipping ones the primary
		// already has and links between the merged tickets themselves.
		for _, side := range [][2]string{{"src", "dst"}, {"dst", "src"}} {
			a, b := side[0], side[1]
			if _, err := tx.Exec(ctx, fmt.Sprintf(`INSERT INTO links (src_type, src_id, dst_type, dst_id, kind, created_at)
				SELECT CASE WHEN '%[1]s'='src' THEN 'ticket' ELSE l.src_type END, CASE WHEN '%[1]s'='src' THEN $1::bigint ELSE l.src_id END,
				       CASE WHEN '%[1]s'='dst' THEN 'ticket' ELSE l.dst_type END, CASE WHEN '%[1]s'='dst' THEN $1::bigint ELSE l.dst_id END,
				       l.kind, l.created_at
				FROM links l WHERE l.%[1]s_type='ticket' AND l.%[1]s_id = ANY($2)
				  AND NOT (l.%[2]s_type='ticket' AND (l.%[2]s_id = ANY($2) OR l.%[2]s_id = $1))
				ON CONFLICT DO NOTHING`, a, b), primary, ids); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM links WHERE (src_type='ticket' AND src_id = ANY($1)) OR (dst_type='ticket' AND dst_id = ANY($1))`, ids); err != nil {
			return err
		}

		// Cc: the other requesters (and who they copied), not the primary's own.
		if in.AddCc {
			cc := append([]string{}, p.cc...)
			for _, id := range ids {
				for _, e := range append([]string{got[id].req}, got[id].cc...) {
					e = strings.ToLower(strings.TrimSpace(e))
					if e == "" || e == p.req || slices.Contains(cc, e) {
						continue
					}
					if len(cc) >= 20 {
						break
					}
					cc = append(cc, e)
					res.CcAdded = append(res.CcAdded, e)
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE tickets SET cc_emails=$2 WHERE id=$1`, primary, cc); err != nil {
				return err
			}
		}

		// Counters of the primary from its (now larger) conversation; it is
		// unread if any merged ticket was.
		if _, err := tx.Exec(ctx, `UPDATE tickets t SET
			message_count = (SELECT count(DISTINCT coalesce(m.message_id || ' ' || lower(m.from_email), m.id::text)) FROM messages m WHERE m.ticket_id = t.id AND m.direction <> 'note'),
			last_message_at = coalesce((SELECT max(sent_at) FROM messages m WHERE m.ticket_id = t.id), t.last_message_at),
			last_inbound_at = (SELECT max(sent_at) FROM messages m WHERE m.ticket_id = t.id AND m.direction = 'in'),
			last_outbound_at = (SELECT max(sent_at) FROM messages m WHERE m.ticket_id = t.id AND m.direction = 'out'),
			unread = t.unread OR EXISTS (SELECT 1 FROM tickets o WHERE o.id = ANY($2) AND o.unread),
			updated_at = now()
			WHERE t.id = $1`, primary, ids); err != nil {
			return err
		}
		// The merged tickets close quietly (no rules, notices or SLA).
		if _, err := tx.Exec(ctx, `UPDATE tickets SET merged_into_id=$1, merged_at=now(), status='closed', status_changed_at=now(),
			message_count=0, unread=false, snoozed_until=NULL, follow_up_at=NULL, sla_due_at=NULL, resolution_due=NULL, updated_at=now()
			WHERE id = ANY($2)`, primary, ids); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE customer_notices SET state='skipped', note='ticket merged' WHERE ticket_id = ANY($1) AND state='pending'`, ids); err != nil {
			return err
		}

		merged := []map[string]any{}
		for _, id := range ids {
			merged = append(merged, map[string]any{"id": id, "subject": got[id].subject, "requester": got[id].req})
			if err := activity.Record(ctx, tx, "ticket", id, "merged_into", map[string]any{"into": primary, "subject": p.subject}); err != nil {
				return err
			}
		}
		return activity.Record(ctx, tx, "ticket", primary, "merged", map[string]any{"tickets": merged, "messages": res.Messages, "cc_added": res.CcAdded})
	})
	if err != nil {
		return nil, err
	}
	t, err := scanTicket(s.DB.QueryRow(ctx, ticketSelect+` WHERE t.id=$1`, primary))
	res.Ticket = t
	return res, err
}

// SetCc replaces the addresses copied on replies.
func (s *Service) SetCc(ctx context.Context, id int64, emails []string) (*Ticket, error) {
	out := []string{}
	for _, e := range emails {
		e = strings.ToLower(strings.TrimSpace(e))
		if e == "" || slices.Contains(out, e) {
			continue
		}
		if a, err := mail.ParseAddress(e); err != nil || a.Address != e {
			return nil, badRequestf("%q is not an email address.", e)
		}
		out = append(out, e)
	}
	if len(out) > 20 {
		return nil, badRequestf("At most 20 addresses.")
	}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := notMerged(ctx, tx, id); err != nil {
			return err
		}
		var before []string
		if err := tx.QueryRow(ctx, `SELECT cc_emails FROM tickets WHERE id=$1 FOR UPDATE`, id).Scan(&before); err != nil {
			return err
		}
		if slices.Equal(before, out) {
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE tickets SET cc_emails=$2, updated_at=now() WHERE id=$1`, id, out); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", id, "updated", map[string]any{"cc": strings.Join(out, ", ")})
	})
	if err != nil {
		return nil, err
	}
	t, err := scanTicket(s.DB.QueryRow(ctx, ticketSelect+` WHERE t.id=$1`, id))
	return &t, err
}

// isMerged maps ErrMerged for the HTTP layer.
func isMerged(err error) (*ErrMerged, bool) {
	var m *ErrMerged
	return m, errors.As(err, &m)
}

func badRequestf(format string, a ...any) error { return badRequest(fmt.Sprintf(format, a...)) }

// --- HTTP ---

func (h *Handler) merge(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in MergeInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	res, err := h.Svc.Merge(r.Context(), id, in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

func (h *Handler) setCc(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in struct {
		Emails []string `json:"emails"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	t, err := h.Svc.SetCc(r.Context(), id, in.Emails)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, t)
}
