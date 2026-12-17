package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// ErrNoSystemMailbox means no mailbox is connected to send workspace mail.
var ErrNoSystemMailbox = errors.New("no mailbox is connected to send workspace mail; add one in Settings → Mailboxes")

// systemMailbox is the mailbox chosen in Settings (system_mailbox_id), or the
// first connected one when none is chosen or the chosen one is gone.
func (s *Service) systemMailbox(ctx context.Context) (*Mailbox, error) {
	var id *int64
	err := s.DB.QueryRow(ctx, `SELECT coalesce(
		(SELECT m.id FROM app_settings a JOIN mailboxes m ON m.id = (a.value #>> '{}')::bigint WHERE a.key='system_mailbox_id'),
		(SELECT min(id) FROM mailboxes))`).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && id == nil) {
		return nil, ErrNoSystemMailbox
	}
	if err != nil {
		return nil, err
	}
	return s.Mailbox(ctx, *id)
}

// SendSystem sends a plain-text workspace email (an invitation or a password
// reset) from the primary mailbox. Nothing is stored as a ticket.
func (s *Service) SendSystem(ctx context.Context, to, subject, body string) error {
	mb, err := s.systemMailbox(ctx)
	if err != nil {
		return err
	}
	rcpt, err := parseAddrs([]string{to})
	if err != nil || len(rcpt) != 1 {
		return fmt.Errorf("invalid recipient %q", to)
	}
	pw, err := s.password(ctx, mb)
	if err != nil {
		return err
	}
	// Workspace mail is from the company (Settings: sender name), not a queue.
	from := Address{Name: mb.DisplayName, Email: mb.Email}
	if s.Settings != nil {
		if n := s.Settings.SystemFrom(ctx); n != "" {
			from.Name = n
		}
	}
	raw, err := buildMIME(from, rcpt, nil, subject, newMessageID(mb.Email), "", nil, body, textToHTML(body), s.now(), nil)
	if err != nil {
		return err
	}
	sender := s.SMTP
	if sender == nil {
		sender = DefaultSMTPSender
	}
	sctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	if err := sender(sctx, mb, pw, mb.Email, []string{rcpt[0].Email}, raw); err != nil {
		return fmt.Errorf("send failed: %w", err)
	}
	return nil
}
