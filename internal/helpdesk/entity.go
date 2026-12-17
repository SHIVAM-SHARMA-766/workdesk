package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
)

// ResolveTicket implements entity.Resolver for "ticket".
func (s *Service) ResolveTicket(ctx context.Context, id int64) (string, string, error) {
	var subject string
	// A ticket in Trash is gone for links, time and mentions until restored.
	err := s.DB.QueryRow(ctx, `SELECT subject FROM tickets WHERE id=$1 AND deleted_at IS NULL`, id).Scan(&subject)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", fmt.Errorf("ticket %d: %w", id, entity.ErrNotFound)
	}
	if err != nil {
		return "", "", err
	}
	if subject == "" {
		subject = "(no subject)"
	}
	return fmt.Sprintf("#%d %s", id, subject), fmt.Sprintf("/tickets/%d", id), nil
}

// TicketBrief is what other modules may read about a ticket.
type TicketBrief struct {
	ID             int64
	Subject        string
	RequesterName  string
	RequesterEmail string
	FirstText      string
	LastReply      string // newest outbound message, e.g. the fix we sent
}

func (s *Service) TicketBrief(ctx context.Context, id int64) (*TicketBrief, error) {
	b := &TicketBrief{ID: id}
	err := s.DB.QueryRow(ctx, `SELECT t.subject, t.requester_name, t.requester_email,
		coalesce((SELECT left(m.text_body, 2000) FROM messages m WHERE m.ticket_id=t.id AND m.direction='in' ORDER BY m.sent_at, m.id LIMIT 1), ''),
		coalesce((SELECT left(split_part(m.text_body, E'\n-- \n', 1), 4000) FROM messages m WHERE m.ticket_id=t.id AND m.direction='out' ORDER BY m.sent_at DESC, m.id DESC LIMIT 1), '')
		FROM tickets t WHERE t.id=$1`, id).Scan(&b.Subject, &b.RequesterName, &b.RequesterEmail, &b.FirstText, &b.LastReply)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("ticket %d: %w", id, entity.ErrNotFound)
	}
	return b, err
}

// MailRef is one email exchanged with an address (for CRM timelines).
type MailRef struct {
	TicketID     int64     `json:"ticket_id"`
	Direction    string    `json:"direction"`
	Subject      string    `json:"subject"`
	Snippet      string    `json:"snippet"`
	MailboxEmail string    `json:"mailbox_email"`
	SentAt       time.Time `json:"sent_at"`
}

// MailWith lists recent emails from or to any of the addresses.
func (s *Service) MailWith(ctx context.Context, emails []string, limit int) ([]MailRef, error) {
	if len(emails) == 0 {
		return []MailRef{}, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT m.ticket_id, m.direction, m.subject, left(regexp_replace(m.text_body, '\s+', ' ', 'g'), 200),
		mb.email, m.sent_at
		FROM messages m JOIN mailboxes mb ON mb.id = m.mailbox_id
		WHERE m.direction <> 'note' AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.id = m.ticket_id AND t.deleted_at IS NOT NULL)
		  AND (lower(m.from_email) = ANY($1)
		   OR EXISTS (SELECT 1 FROM jsonb_array_elements(m.to_addrs || m.cc_addrs) a WHERE lower(a->>'email') = ANY($1)))
		ORDER BY m.sent_at DESC LIMIT $2`, emails, limit)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[MailRef])
	if out == nil {
		out = []MailRef{}
	}
	return out, err
}
