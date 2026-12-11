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
	netmail "net/mail"
	"slices"
	"strconv"
	"strings"
	"time"

	gomail "github.com/emersion/go-message/mail"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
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
	Bcc  []string `json:"bcc"` // delivered, never shown to the other recipients
	// FollowUpDays > 0 reopens the ticket after that many days if they have not replied.
	FollowUpDays int `json:"follow_up_days"`
	// AttachmentIDs reference rows created by POST /api/uploads.
	AttachmentIDs []int64 `json:"attachment_ids"`
	// SendToBounced confirms sending to an address that bounced before.
	SendToBounced bool `json:"send_to_bounced"`
	// SeenMessageID: the newest message the sender had seen; newer ones from
	// someone else refuse the send (ErrTicketChanged). 0 skips the check.
	SeenMessageID int64 `json:"seen_message_id"`
}

// ErrBouncedRecipient: a recipient bounced before and the sender has not
// confirmed. The client shows the warning and can resend with send_to_bounced.
type ErrBouncedRecipient struct{ Addresses []BouncedAddress }

func (e *ErrBouncedRecipient) Error() string {
	names := make([]string, len(e.Addresses))
	for i, a := range e.Addresses {
		names[i] = a.Email
	}
	return "mail to " + strings.Join(names, ", ") + " bounced before"
}

// checkBounced refuses unconfirmed mail to flagged addresses and returns
// the flagged ones (for the activity log) when confirmed.
func (s *Service) checkBounced(ctx context.Context, confirmed bool, addrs ...[]Address) ([]string, error) {
	var emails []string
	for _, list := range addrs {
		for _, a := range list {
			emails = append(emails, a.Email)
		}
	}
	hit, err := s.Bounced(ctx, emails)
	if err != nil || len(hit) == 0 {
		return nil, err
	}
	if !confirmed {
		return nil, &ErrBouncedRecipient{Addresses: hit}
	}
	out := make([]string, len(hit))
	for i, h := range hit {
		out[i] = h.Email
	}
	return out, nil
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

// outgoing is one email about to leave a mailbox.
type outgoing struct {
	mb            *Mailbox
	to, cc, bcc   []Address
	subject, body string
	inReplyTo     string
	refs          []string
	attachmentIDs []int64
	files         []Upload // stored files sent again (a forward's attachments)
}

// sentMail is what was actually delivered, ready to be recorded.
type sentMail struct {
	msgID, subject, text string
	to, cc, bcc          []Address
	inReplyTo            string
	refs                 []string
	uploads              []Upload
	at                   time.Time
}

// parseAddrs accepts "a@b.com", "Name <a@b.com>", comma/space separated.
func parseAddrs(list []string) ([]Address, error) {
	var out []Address
	for _, raw := range list {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		a, err := netmail.ParseAddress(raw)
		if err != nil || !strings.Contains(a.Address, ".") {
			return nil, fmt.Errorf("%w: invalid address %q", ErrInvalidPatch, raw)
		}
		out = append(out, Address{Name: a.Name, Email: strings.ToLower(a.Address)})
	}
	return out, nil
}

// send builds and delivers the message. Nothing is stored here: if SMTP fails
// the caller records nothing and reports the error.
func (s *Service) send(ctx context.Context, o outgoing) (*sentMail, error) {
	if strings.TrimSpace(o.body) == "" {
		return nil, ErrEmptyBody
	}
	if len(o.to) == 0 {
		return nil, fmt.Errorf("%w: at least one recipient is required", ErrInvalidPatch)
	}
	if len(o.to)+len(o.cc)+len(o.bcc) > 50 {
		return nil, fmt.Errorf("%w: too many recipients", ErrInvalidPatch)
	}
	pw, err := s.password(o.mb)
	if err != nil {
		return nil, err
	}
	text := strings.TrimSpace(o.body)
	if sig := strings.TrimSpace(o.mb.Signature); sig != "" {
		text += "\n\n-- \n" + sig
	}
	uploads, err := s.loadUploads(ctx, o.attachmentIDs)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidPatch, err)
	}
	if len(o.files) > 0 {
		total := int64(0)
		for _, u := range uploads {
			total += u.Size
		}
		for _, f := range o.files {
			total += f.Size
		}
		if total > maxReplyAttachSum {
			return nil, fmt.Errorf("%w: attachments exceed 20 MB in total; leave the original attachments out or send fewer files", ErrInvalidPatch)
		}
		uploads = append(uploads, o.files...)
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
	sm := &sentMail{msgID: newMessageID(o.mb.Email), subject: o.subject, text: text, to: o.to, cc: o.cc, bcc: o.bcc,
		inReplyTo: o.inReplyTo, refs: o.refs, uploads: uploads, at: s.now()}
	from := Address{Name: o.mb.DisplayName, Email: o.mb.Email}
	raw, err := buildMIME(from, o.to, o.cc, sm.subject, sm.msgID, o.inReplyTo, o.refs, text, sm.at, atts)
	if err != nil {
		return nil, err
	}
	// Bcc goes to the envelope only: the headers above leave it out.
	var rcpts []string
	for _, a := range append(append(append([]Address{}, o.to...), o.cc...), o.bcc...) {
		if !slices.Contains(rcpts, a.Email) {
			rcpts = append(rcpts, a.Email)
		}
	}
	sender := s.SMTP
	if sender == nil {
		sender = DefaultSMTPSender
	}
	sctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	if err := sender(sctx, o.mb, pw, o.mb.Email, rcpts, raw); err != nil {
		return nil, fmt.Errorf("send failed: %w", err)
	}
	return sm, nil
}

// recordOutbound stores a delivered message and its attachments on a ticket.
func recordOutbound(ctx context.Context, tx pgx.Tx, ticketID int64, mb *Mailbox, sm *sentMail) (int64, error) {
	toJ, _ := json.Marshal(nonNil(sm.to))
	ccJ, _ := json.Marshal(nonNil(sm.cc))
	bccJ, _ := json.Marshal(nonNil(sm.bcc))
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, message_id, in_reply_to, refs,
		from_email, from_name, to_addrs, cc_addrs, bcc_addrs, subject, text_body, html_body, sent_at, author_id)
		VALUES ($1,$2,'out',$3,$4,$5,$6,$7,$8,$9,$15,$10,$11,$12,$13, nullif($14::bigint, 0)) RETURNING id`,
		ticketID, mb.ID, sm.msgID, sm.inReplyTo, nonNilS(sm.refs), mb.Email, mb.DisplayName, toJ, ccJ, sm.subject,
		sm.text, textToHTML(sm.text), sm.at, access.User(ctx), bccJ).Scan(&id); err != nil {
		return 0, err
	}
	for _, u := range sm.uploads {
		if _, err := tx.Exec(ctx, `INSERT INTO attachments (message_id, file_sha256, filename, content_type, size)
			VALUES ($1,$2,$3,$4,$5)`, id, u.sha, u.Filename, u.ContentType, u.Size); err != nil {
			return 0, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM uploads WHERE id=$1`, u.ID); err != nil {
			return 0, err
		}
	}
	return id, nil
}

func followUpAt(now time.Time, days int) *time.Time {
	if days <= 0 {
		return nil
	}
	t := now.AddDate(0, 0, days)
	return &t
}

// Reply sends an email on a ticket from its mailbox, threaded onto the
// conversation, and records it.
func (s *Service) Reply(ctx context.Context, ticketID int64, in ReplyInput) (*Message, error) {
	if strings.TrimSpace(in.Body) == "" {
		return nil, ErrEmptyBody
	}
	if in.FollowUpDays < 0 || in.FollowUpDays > 90 {
		return nil, fmt.Errorf("%w: follow-up must be 0-90 days", ErrInvalidPatch)
	}
	var (
		mailboxID                  int64
		subject, reqEmail, reqName string
	)
	var mergedInto *int64
	if err := s.DB.QueryRow(ctx, `SELECT mailbox_id, subject, requester_email, requester_name, merged_into_id FROM tickets WHERE id=$1`, ticketID).
		Scan(&mailboxID, &subject, &reqEmail, &reqName, &mergedInto); err != nil {
		return nil, err
	}
	if mergedInto != nil {
		return nil, &ErrMerged{Into: *mergedInto}
	}
	// Someone else wrote since this reply was started: show it first.
	if err := s.checkSeen(ctx, ticketID, in.SeenMessageID); err != nil {
		return nil, err
	}
	if reqEmail == "" {
		return nil, errors.New("ticket has no requester address")
	}
	mb, err := s.Mailbox(ctx, mailboxID)
	if err != nil {
		return nil, err
	}

	// Thread onto the newest real email in the conversation.
	var lastID string
	var lastRefs []string
	err = s.DB.QueryRow(ctx, `SELECT message_id, refs FROM messages WHERE ticket_id=$1 AND direction <> 'note' AND kind NOT IN ('bounce','forward','forward_reply')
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
	cc, err := parseAddrs(in.Cc)
	if err != nil {
		return nil, err
	}
	bcc, err := parseAddrs(in.Bcc)
	if err != nil {
		return nil, err
	}
	to := []Address{{Name: reqName, Email: reqEmail}}
	flagged, err := s.checkBounced(ctx, in.SendToBounced, to, cc, bcc)
	if err != nil {
		return nil, err
	}
	sm, err := s.send(ctx, outgoing{mb: mb, to: to, cc: cc, bcc: bcc,
		subject: replySubject(subject), body: in.Body, inReplyTo: lastID, refs: refs, attachmentIDs: in.AttachmentIDs})
	if err != nil {
		return nil, err
	}
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		return withEvents(ctx, tx, ticketID, performerOf(ctx), []Event{{Type: "agent_replied"}}, func() error {
			var err error
			if id, err = recordOutbound(ctx, tx, ticketID, mb, sm); err != nil {
				return err
			}
			var before, after string
			if err := tx.QueryRow(ctx, `SELECT status FROM tickets WHERE id=$1`, ticketID).Scan(&before); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `UPDATE tickets SET message_count = message_count + 1, last_message_at=$2, last_outbound_at=$2,
			unread=false, status = CASE WHEN status IN ('new','open') THEN 'pending' ELSE status END,
			follow_up_at=$3, updated_at=now() WHERE id=$1 RETURNING status`, ticketID, sm.at, followUpAt(sm.at, in.FollowUpDays)).Scan(&after); err != nil {
				return err
			}
			// The reply stops the response clock; Waiting on them may pause the rest.
			if err := slaOutbound(ctx, tx, ticketID, sm.at); err != nil {
				return err
			}
			if err := slaTransition(ctx, tx, ticketID, before, after, s.now()); err != nil {
				return err
			}
			act := map[string]any{"to": reqEmail}
			if len(flagged) > 0 {
				act["despite_bounce"] = flagged
			}
			return activity.Record(ctx, tx, "ticket", ticketID, "replied", act)
		})
	})
	if err != nil {
		// Mail already left; surface the DB problem but say so.
		return nil, fmt.Errorf("reply was sent but could not be saved: %w", err)
	}
	return s.message(ctx, id)
}

type ComposeInput struct {
	MailboxID     int64    `json:"mailbox_id"`
	To            []string `json:"to"`
	Cc            []string `json:"cc"`
	Bcc           []string `json:"bcc"`
	Subject       string   `json:"subject"`
	Body          string   `json:"body"`
	AttachmentIDs []int64  `json:"attachment_ids"`
	FollowUpDays  int      `json:"follow_up_days"`
	SendToBounced bool     `json:"send_to_bounced"`
}

// Compose sends a brand-new email and opens a ticket for the conversation
// (status pending: waiting on them). Their reply threads back into it.
func (s *Service) Compose(ctx context.Context, in ComposeInput) (int64, error) {
	if in.FollowUpDays < 0 || in.FollowUpDays > 90 {
		return 0, fmt.Errorf("%w: follow-up must be 0-90 days", ErrInvalidPatch)
	}
	subject := strings.TrimSpace(in.Subject)
	if subject == "" {
		return 0, fmt.Errorf("%w: subject is required", ErrInvalidPatch)
	}
	mb, err := s.Mailbox(ctx, in.MailboxID)
	if err != nil {
		return 0, err
	}
	if ids, limited := access.LimitFor(ctx, access.Tickets); limited && (mb.ProjectID == nil || !slices.Contains(ids, *mb.ProjectID)) {
		return 0, fmt.Errorf("%w: you cannot send from this mailbox; its tickets belong to a project you do not have", ErrInvalidPatch)
	}
	to, err := parseAddrs(in.To)
	if err != nil {
		return 0, err
	}
	cc, err := parseAddrs(in.Cc)
	if err != nil {
		return 0, err
	}
	bcc, err := parseAddrs(in.Bcc)
	if err != nil {
		return 0, err
	}
	flagged, err := s.checkBounced(ctx, in.SendToBounced, to, cc, bcc)
	if err != nil {
		return 0, err
	}
	sm, err := s.send(ctx, outgoing{mb: mb, to: to, cc: cc, bcc: bcc, subject: subject, body: in.Body, attachmentIDs: in.AttachmentIDs})
	if err != nil {
		return 0, err
	}
	var ticketID int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, unread,
			message_count, last_message_at, last_outbound_at, follow_up_at, created_at, project_id)
			VALUES ($1,$2,$3,$4,'pending',false,1,$5,$5,$6,$5,$7) RETURNING id`,
			mb.ID, subject, to[0].Email, to[0].Name, sm.at, followUpAt(sm.at, in.FollowUpDays), mb.ProjectID).Scan(&ticketID); err != nil {
			return err
		}
		if _, err := recordOutbound(ctx, tx, ticketID, mb, sm); err != nil {
			return err
		}
		if err := slaNewOutboundTicket(ctx, tx, ticketID, sm.at); err != nil {
			return err
		}
		act := map[string]any{"to": to[0].Email}
		if len(flagged) > 0 {
			act["despite_bounce"] = flagged
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "composed", act)
	})
	if err != nil {
		return 0, fmt.Errorf("email was sent but could not be saved: %w", err)
	}
	return ticketID, nil
}

// AddNote stores an internal note; it never leaves workdesk.
func (s *Service) AddNote(ctx context.Context, ticketID int64, body string) (*Message, error) {
	body = strings.TrimSpace(body)
	if body == "" {
		return nil, ErrEmptyBody
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		return withEvents(ctx, tx, ticketID, performerOf(ctx), []Event{{Type: "note_added"}}, func() error {
			var err error
			id, err = s.addNoteTx(ctx, tx, ticketID, body)
			return err
		})
	})
	if err != nil {
		return nil, err
	}
	return s.message(ctx, id)
}

func (s *Service) addNoteTx(ctx context.Context, tx pgx.Tx, ticketID int64, body string) (int64, error) {
	var id int64
	err := func() error {
		if err := notMerged(ctx, tx, ticketID); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, text_body, sent_at, author_id)
			SELECT id, mailbox_id, 'note', $2, $3, nullif($4::bigint, 0) FROM tickets WHERE id=$1 RETURNING id`, ticketID, body, s.now(), access.User(ctx)).Scan(&id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE tickets SET updated_at=now() WHERE id=$1`, ticketID); err != nil {
			return err
		}
		if err := notifyMentions(ctx, tx, ticketID, body); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "note_added", nil)
	}()
	return id, err
}
