package helpdesk

import (
	"context"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// The unified inbox: every mailbox in one list. This file has what only
// matters once there are several of them: how many tickets of a list each
// mailbox holds, and one email that reached more than one mailbox (each
// opens its own ticket, as they may belong to different clients).

// MailboxCount is one mailbox's share of a list.
type MailboxCount struct {
	MailboxID int64 `json:"mailbox_id"`
	Total     int   `json:"total"`
	Unread    int   `json:"unread"`
}

// MailboxCounts splits the tickets f matches by mailbox, whatever mailbox f
// itself asks for. Mailboxes without any are left out.
func (s *Service) MailboxCounts(ctx context.Context, f ListFilter) ([]MailboxCount, error) {
	f.Scope, f.Scoped = access.LimitFor(ctx, access.Tickets)
	f.Me = access.User(ctx)
	f.MailboxID, f.MailboxIDs = 0, nil
	if err := s.resolveFieldFilters(ctx, &f); err != nil {
		return nil, err
	}
	args, arg := argList()
	conds := filterSQL(f, arg)
	rows, err := s.DB.Query(ctx, `SELECT t.mailbox_id, count(*), count(*) FILTER (WHERE t.unread) FROM tickets t
		WHERE `+strings.Join(conds, " AND ")+` GROUP BY 1 ORDER BY 1`, *args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[MailboxCount])
	if out == nil {
		out = []MailboxCount{}
	}
	return out, err
}

// TicketCopy is another ticket opened by the same email in another mailbox.
type TicketCopy struct {
	TicketID     int64  `json:"ticket_id"`
	MailboxID    int64  `json:"mailbox_id"`
	MailboxEmail string `json:"mailbox_email"`
	Status       string `json:"status"`
	StatusName   string `json:"status_name"`
	AssigneeName string `json:"assignee_name"`
	Archived     bool   `json:"archived"`
}

// copiesOf finds, for each ticket, the other tickets holding the same
// customer email from another mailbox: same Message-ID and same sender (an
// id alone can be reused by anyone). Merged, deleted and spam tickets, and
// tickets outside the person's clients, are left out.
func (s *Service) copiesOf(ctx context.Context, ids []int64) (map[int64][]TicketCopy, error) {
	out := map[int64][]TicketCopy{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT DISTINCT m.ticket_id, t.id, t.mailbox_id, mb.email, t.status, coalesce(cs.name, ''),
			coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = t.assignee_id), ''), t.archived_at IS NOT NULL
		FROM messages m
		JOIN messages o ON o.message_id = m.message_id AND o.mailbox_id <> m.mailbox_id AND o.ticket_id <> m.ticket_id
			AND o.direction = 'in' AND lower(o.from_email) = lower(m.from_email)
		JOIN tickets t ON t.id = o.ticket_id AND t.deleted_at IS NULL AND t.merged_into_id IS NULL AND t.status <> 'spam'
		JOIN mailboxes mb ON mb.id = t.mailbox_id
		LEFT JOIN ticket_statuses cs ON cs.id = t.status_id
		WHERE m.ticket_id = ANY($1) AND m.direction = 'in' AND ($2::bigint[] IS NULL OR t.project_id = ANY($2))
		ORDER BY m.ticket_id, t.id`, ids, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var of int64
		var c TicketCopy
		if err := rows.Scan(&of, &c.TicketID, &c.MailboxID, &c.MailboxEmail, &c.Status, &c.StatusName, &c.AssigneeName, &c.Archived); err != nil {
			return nil, err
		}
		out[of] = append(out[of], c)
	}
	return out, rows.Err()
}

// foldCopies shows one email once: after two such tickets are merged the
// conversation holds a copy per mailbox. The first copy stays (our own sent
// one before a received one) and names the other mailboxes.
func foldCopies(msgs []Message) []Message {
	type key struct{ id, from string }
	at := map[key]int{}
	out := msgs[:0:0]
	for _, m := range msgs {
		if m.messageID == "" || m.Direction == "note" {
			out = append(out, m)
			continue
		}
		k := key{m.messageID, strings.ToLower(m.FromEmail)}
		i, seen := at[k]
		if !seen {
			at[k] = len(out)
			out = append(out, m)
			continue
		}
		first := out[i]
		if first.Direction == "in" && m.Direction == "out" {
			first, m = m, first
		}
		first.AlsoIn = append(append(first.AlsoIn, m.AlsoIn...), m.mailbox)
		out[i] = first
	}
	return out
}

func (h *Handler) mailboxCounts(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.MailboxCounts(r.Context(), filterFromValues(r.URL.Query()))
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}
