package helpdesk

import (
	"context"
	"errors"
	"fmt"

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
