package helpdesk

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

// AddTaskNote copies a comment from a linked task onto a ticket as a private
// note (never emailed). The note remembers the task, so the ticket can link
// back and the task's thread can leave it out.
func (s *Service) AddTaskNote(ctx context.Context, ticketID, issueID int64, body string) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, text_body, sent_at, author_id, from_issue_id)
			SELECT id, mailbox_id, 'note', $2, $3, nullif($4::bigint, 0), $5 FROM tickets WHERE id=$1`,
			ticketID, body, s.now(), access.User(ctx), issueID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE tickets SET updated_at=now() WHERE id=$1`, ticketID); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "note_added", map[string]any{"from_issue": issueID})
	})
}

// ThreadItem is one email on a linked ticket, as shown on a task.
type ThreadItem struct {
	ID         int64     `json:"id"`
	TicketID   int64     `json:"ticket_id"`
	Direction  string    `json:"direction"` // in | out | note
	FromName   string    `json:"from_name"`
	FromEmail  string    `json:"from_email"`
	AuthorName string    `json:"author_name"`
	Subject    string    `json:"subject"`
	Text       string    `json:"text"`
	SentAt     time.Time `json:"sent_at"`
}

// TicketThread returns the conversation of the given tickets, oldest first,
// limited to tickets the person may open, with each ticket's own fields
// (status, group, assignee, SLA) for the task's ticket card. Notes copied from tasks are left
// out (they are the task's own comments).
func (s *Service) TicketThread(ctx context.Context, ticketIDs []int64) ([]Ticket, []ThreadItem, error) {
	tickets, items := []Ticket{}, []ThreadItem{}
	if len(ticketIDs) == 0 || !access.From(ctx).Can("tickets") {
		return tickets, items, nil
	}
	scope := scopeArg(ctx)
	rows, err := s.DB.Query(ctx, ticketSelect+`
		WHERE t.id = ANY($1) AND ($2::bigint[] IS NULL OR t.project_id = ANY($2)) ORDER BY t.id`, ticketIDs, scope)
	if err != nil {
		return nil, nil, err
	}
	if tickets, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Ticket, error) { return scanTicket(row) }); err != nil {
		return nil, nil, err
	}
	if len(tickets) == 0 {
		return []Ticket{}, items, nil
	}
	visible := make([]int64, len(tickets))
	for i, t := range tickets {
		visible[i] = t.ID
	}
	rows, err = s.DB.Query(ctx, `SELECT m.id, m.ticket_id, m.direction, m.from_name, m.from_email,
		coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = m.author_id), ''),
		m.subject, left(m.text_body, 4000), m.sent_at
		FROM messages m WHERE m.ticket_id = ANY($1) AND m.from_issue_id IS NULL
		ORDER BY m.sent_at, m.id LIMIT 300`, visible)
	if err != nil {
		return nil, nil, err
	}
	items, err = pgx.CollectRows(rows, pgx.RowToStructByPos[ThreadItem])
	if items == nil {
		items = []ThreadItem{}
	}
	return tickets, items, err
}
