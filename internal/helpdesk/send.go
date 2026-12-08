package helpdesk

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"strconv"
	"strings"
	"time"

	gomail "github.com/emersion/go-message/mail"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

// SMTPSender delivers a finished RFC 5322 message.
type SMTPSender func(ctx context.Context, m *Mailbox, password, from string, rcpts []string, msg []byte) error

func DefaultSMTPSender(_ context.Context, m *Mailbox, password, from string, rcpts []string, msg []byte) error {
	addr := net.JoinHostPort(m.SMTPHost, strconv.Itoa(m.SMTPPort))
	var (
		c   *smtp.Client
		err error
	)
	if m.SMTPPort == 465 {
		c, err = smtp.DialTLS(addr, nil)
	} else {
		c, err = smtp.DialStartTLS(addr, nil)
	}
	if err != nil {
		return fmt.Errorf("connect %s: %w", addr, err)
	}
	defer c.Close()
	if err := c.Auth(sasl.NewPlainClient("", m.Username, password)); err != nil {
		return fmt.Errorf("smtp login failed (check the app password): %w", err)
	}
	if err := c.SendMail(from, rcpts, bytes.NewReader(msg)); err != nil {
		return err
	}
	return c.Quit()
}

type ReplyInput struct {
	Body string   `json:"body"`
	Cc   []string `json:"cc"`
	// FollowUpDays > 0 reopens the ticket after that many days if they have not replied.
	FollowUpDays int `json:"follow_up_days"`
	// AttachmentIDs reference rows created by POST /api/uploads.
	AttachmentIDs []int64 `json:"attachment_ids"`
}

type outAttachment struct {
	Name, ContentType string
	Data              []byte
}

var ErrEmptyBody = errors.New("message body is empty")

func newMessageID(email string) string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	domain := "workdesk.local"
	if i := strings.LastIndex(email, "@"); i >= 0 {
		domain = email[i+1:]
	}
	return "wd." + hex.EncodeToString(b) + "@" + domain
}

func replySubject(s string) string {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(s)), "re:") {
		return s
	}
	if s == "" {
		return "Re: (no subject)"
	}
	return "Re: " + s
}

func textToHTML(s string) string {
	var b strings.Builder
	b.WriteString(`<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">`)
	for i, para := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n\n") {
		if i > 0 {
			b.WriteString("<br><br>")
		}
		b.WriteString(strings.ReplaceAll(html.EscapeString(para), "\n", "<br>"))
	}
	b.WriteString("</div>")
	return b.String()
}

// buildMIME renders a multipart/alternative message with threading headers.
func buildMIME(from Address, to []Address, cc []Address, subject, msgID, inReplyTo string, refs []string, text string, date time.Time, atts []outAttachment) ([]byte, error) {
	var h gomail.Header
	h.SetDate(date)
	h.SetAddressList("From", []*gomail.Address{{Name: from.Name, Address: from.Email}})
	conv := func(as []Address) []*gomail.Address {
		out := make([]*gomail.Address, 0, len(as))
		for _, a := range as {
			out = append(out, &gomail.Address{Name: a.Name, Address: a.Email})
		}
		return out
	}
	h.SetAddressList("To", conv(to))
	if len(cc) > 0 {
		h.SetAddressList("Cc", conv(cc))
	}
	h.SetSubject(subject)
	h.SetMessageID(msgID)
	if inReplyTo != "" {
		h.Set("In-Reply-To", "<"+inReplyTo+">")
	}
	if len(refs) > 0 {
		parts := make([]string, len(refs))
		for i, r := range refs {
			parts[i] = "<" + r + ">"
		}
		h.Set("References", strings.Join(parts, " "))
	}
	h.Set("X-Mailer", "workdesk")

	var buf bytes.Buffer
	w, err := gomail.CreateWriter(&buf, h)
	if err != nil {
		return nil, err
	}
	alt, err := w.CreateInline()
	if err != nil {
		return nil, err
	}
	for _, p := range []struct{ ct, body string }{{"text/plain", text}, {"text/html", textToHTML(text)}} {
		var ph gomail.InlineHeader
		ph.SetContentType(p.ct, map[string]string{"charset": "utf-8"})
		pw, err := alt.CreatePart(ph)
		if err != nil {
			return nil, err
		}
		if _, err := pw.Write([]byte(p.body)); err != nil {
			return nil, err
		}
		pw.Close()
	}
	alt.Close()
	for _, a := range atts {
		var ah gomail.AttachmentHeader
		ah.SetContentType(a.ContentType, nil)
		ah.SetFilename(a.Name)
		aw, err := w.CreateAttachment(ah)
		if err != nil {
			return nil, err
		}
		if _, err := aw.Write(a.Data); err != nil {
			return nil, err
		}
		aw.Close()
	}
	w.Close()
	return buf.Bytes(), nil
}

// Reply sends an email on a ticket from its mailbox, threaded onto the
// conversation, and records it. The send happens before the insert: if SMTP
// fails nothing is stored and the caller sees the error.
func (s *Service) Reply(ctx context.Context, ticketID int64, in ReplyInput) (*Message, error) {
	body := strings.TrimSpace(in.Body)
	if body == "" {
		return nil, ErrEmptyBody
	}
	if in.FollowUpDays < 0 || in.FollowUpDays > 90 {
		return nil, fmt.Errorf("%w: follow-up must be 0-90 days", ErrInvalidPatch)
	}
	var (
		mailboxID                  int64
		subject, reqEmail, reqName string
	)
	if err := s.DB.QueryRow(ctx, `SELECT mailbox_id, subject, requester_email, requester_name FROM tickets WHERE id=$1`, ticketID).
		Scan(&mailboxID, &subject, &reqEmail, &reqName); err != nil {
		return nil, err
	}
	if reqEmail == "" {
		return nil, errors.New("ticket has no requester address")
	}
	mb, err := s.Mailbox(ctx, mailboxID)
	if err != nil {
		return nil, err
	}
	pw, err := s.password(mb)
	if err != nil {
		return nil, err
	}

	// Thread onto the newest real email in the conversation.
	var lastID string
	var lastRefs []string
	err = s.DB.QueryRow(ctx, `SELECT message_id, refs FROM messages WHERE ticket_id=$1 AND direction <> 'note'
		AND message_id IS NOT NULL ORDER BY sent_at DESC, id DESC LIMIT 1`, ticketID).Scan(&lastID, &lastRefs)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	refs := lastRefs
	if lastID != "" {
		refs = append(append([]string{}, lastRefs...), lastID)
	}
	if len(refs) > 20 { // keep the root and the most recent ones (RFC 5322 §3.6.4 guidance)
		refs = append([]string{refs[0]}, refs[len(refs)-19:]...)
	}

	text := body
	if sig := strings.TrimSpace(mb.Signature); sig != "" {
		text += "\n\n-- \n" + sig
	}
	from := Address{Name: mb.DisplayName, Email: mb.Email}
	to := []Address{{Name: reqName, Email: reqEmail}}
	var cc []Address
	for _, c := range in.Cc {
		if c = strings.TrimSpace(strings.ToLower(c)); c != "" {
			if !strings.Contains(c, "@") {
				return nil, fmt.Errorf("invalid cc address %q", c)
			}
			cc = append(cc, Address{Email: c})
		}
	}
	uploads, err := s.loadUploads(ctx, in.AttachmentIDs)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidPatch, err)
	}
	var atts []outAttachment
	for _, u := range uploads {
		f, err := s.Files.Open(u.sha)
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(io.LimitReader(f, maxUpload+1))
		f.Close()
		if err != nil {
			return nil, err
		}
		atts = append(atts, outAttachment{Name: u.Filename, ContentType: u.ContentType, Data: data})
	}

	now := s.now()
	msgID := newMessageID(mb.Email)
	subj := replySubject(subject)
	raw, err := buildMIME(from, to, cc, subj, msgID, lastID, refs, text, now, atts)
	if err != nil {
		return nil, err
	}
	rcpts := []string{reqEmail}
	for _, c := range cc {
		rcpts = append(rcpts, c.Email)
	}
	sender := s.SMTP
	if sender == nil {
		sender = DefaultSMTPSender
	}
	sctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	if err := sender(sctx, mb, pw, mb.Email, rcpts, raw); err != nil {
		return nil, fmt.Errorf("send failed: %w", err)
	}

	toJ, _ := json.Marshal(to)
	ccJ, _ := json.Marshal(nonNil(cc))
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, message_id, in_reply_to, refs,
			from_email, from_name, to_addrs, cc_addrs, subject, text_body, html_body, sent_at)
			VALUES ($1,$2,'out',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
			ticketID, mb.ID, msgID, lastID, nonNilS(refs), mb.Email, mb.DisplayName, toJ, ccJ, subj, text, textToHTML(text), now).Scan(&id); err != nil {
			return err
		}
		for _, u := range uploads {
			if _, err := tx.Exec(ctx, `INSERT INTO attachments (message_id, file_sha256, filename, content_type, size)
				VALUES ($1,$2,$3,$4,$5)`, id, u.sha, u.Filename, u.ContentType, u.Size); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM uploads WHERE id=$1`, u.ID); err != nil {
				return err
			}
		}
		var followUp *time.Time
		if in.FollowUpDays > 0 {
			t := now.AddDate(0, 0, in.FollowUpDays)
			followUp = &t
		}
		if _, err := tx.Exec(ctx, `UPDATE tickets SET message_count = message_count + 1, last_message_at=$2, last_outbound_at=$2,
			unread=false, status = CASE WHEN status IN ('new','open') THEN 'pending' ELSE status END,
			follow_up_at=$3, sla_due_at=NULL, updated_at=now() WHERE id=$1`, ticketID, now, followUp); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "replied", map[string]any{"to": reqEmail})
	})
	if err != nil {
		// Mail already left; surface the DB problem but say so.
		return nil, fmt.Errorf("reply was sent but could not be saved: %w", err)
	}
	return s.message(ctx, id)
}

// AddNote stores an internal note; it never leaves workdesk.
func (s *Service) AddNote(ctx context.Context, ticketID int64, body string) (*Message, error) {
	body = strings.TrimSpace(body)
	if body == "" {
		return nil, ErrEmptyBody
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, text_body, sent_at)
			SELECT id, mailbox_id, 'note', $2, $3 FROM tickets WHERE id=$1 RETURNING id`, ticketID, body, s.now()).Scan(&id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE tickets SET updated_at=now() WHERE id=$1`, ticketID); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "note_added", nil)
	})
	if err != nil {
		return nil, err
	}
	return s.message(ctx, id)
}
