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
	"log/slog"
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
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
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
	if m.oauth() {
		if err := c.Auth(xoauth2(m.Username, password)); err != nil {
			return fmt.Errorf("smtp login failed (sign in with %s again): %w", oauthLabel[m.AuthMethod], err)
		}
	} else if err := c.Auth(sasl.NewPlainClient("", m.Username, password)); err != nil {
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

// errSendFailed: the mail server did not take the message; nothing was saved.
var errSendFailed = errors.New("send failed")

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

func textToHTML(s string) string { return mailWrap + textBlock(s) + "</div>" }

func htmlEscape(s string) string { return html.EscapeString(s) }

// buildMIME renders a multipart/alternative message with threading headers.
func buildMIME(from Address, to []Address, cc []Address, subject, msgID, inReplyTo string, refs []string, text, htmlBody string, date time.Time, atts []outAttachment) ([]byte, error) {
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
	for _, p := range []struct{ ct, body string }{{"text/plain", text}, {"text/html", htmlBody}} {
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
	mb *Mailbox
	// from: the From address (a ticket's alias); empty = the mailbox.
	from          Address
	to, cc, bcc   []Address
	subject, body string
	// markdown: body is the agent's own Markdown; else verbatim text.
	markdown bool
	// tail is verbatim text after the body (a forwarded email).
	tail          string
	inReplyTo     string
	refs          []string
	attachmentIDs []int64
	files         []Upload // stored files sent again (a forward's attachments)
	// byAgent: written by the signed-in person, so their own signature goes
	// in; automatic mail leaves it false.
	byAgent bool
}

// sentMail is what was actually delivered, ready to be recorded.
type sentMail struct {
	from                 Address
	msgID, subject, text string
	html                 string // the HTML part, as sent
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
	// A forward (tail) needs no words of its own.
	if strings.TrimSpace(o.body) == "" && o.tail == "" {
		return nil, ErrEmptyBody
	}
	if len(o.to) == 0 {
		return nil, fmt.Errorf("%w: at least one recipient is required", ErrInvalidPatch)
	}
	if len(o.to)+len(o.cc)+len(o.bcc) > 50 {
		return nil, fmt.Errorf("%w: too many recipients", ErrInvalidPatch)
	}
	pw, err := s.password(ctx, o.mb)
	if err != nil {
		return nil, err
	}
	var who *sender
	if o.byAgent {
		if who, err = s.senderOf(ctx); err != nil {
			return nil, err
		}
	}
	text, body := mailParts(o.body, o.markdown, o.tail, signatureFor(o.mb, who))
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
	from := o.from
	if from.Email == "" {
		from = o.mb.fromAddress("")
	}
	sm := &sentMail{from: from, msgID: newMessageID(from.Email), subject: o.subject, text: text, html: body, to: o.to, cc: o.cc, bcc: o.bcc,
		inReplyTo: o.inReplyTo, refs: o.refs, uploads: uploads, at: s.now()}
	raw, err := buildMIME(from, o.to, o.cc, sm.subject, sm.msgID, o.inReplyTo, o.refs, text, body, sm.at, atts)
	if err != nil {
		return nil, err
	}
	// Bcc goes to the envelope only (and the envelope sender stays the
	// mailbox, which is the account that signs in): the headers above leave it out.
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
		return nil, fmt.Errorf("%w: %w", errSendFailed, err)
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
		ticketID, mb.ID, sm.msgID, sm.inReplyTo, nonNilS(sm.refs), sm.from.Email, sm.from.Name, toJ, ccJ, sm.subject,
		sm.text, sm.html, sm.at, access.User(ctx), bccJ).Scan(&id); err != nil {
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
		replyFrom                  string
	)
	var mergedInto *int64
	if err := s.DB.QueryRow(ctx, `SELECT mailbox_id, subject, requester_email, requester_name, merged_into_id, reply_from FROM tickets WHERE id=$1`, ticketID).
		Scan(&mailboxID, &subject, &reqEmail, &reqName, &mergedInto, &replyFrom); err != nil {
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
	sm, err := s.send(ctx, outgoing{mb: mb, from: mb.fromAddress(replyFrom), to: to, cc: cc, bcc: bcc,
		subject: replySubject(subject), body: in.Body, markdown: true, inReplyTo: lastID, refs: refs, attachmentIDs: in.AttachmentIDs, byAgent: true})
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
	MailboxID int64 `json:"mailbox_id"`
	// From: one of the mailbox's aliases; "" = the mailbox's own address.
	From          string   `json:"from"`
	To            []string `json:"to"`
	Cc            []string `json:"cc"`
	Bcc           []string `json:"bcc"`
	Subject       string   `json:"subject"`
	Body          string   `json:"body"`
	AttachmentIDs []int64  `json:"attachment_ids"`
	FollowUpDays  int      `json:"follow_up_days"`
	SendToBounced bool     `json:"send_to_bounced"`

	// The ticket's properties. They are checked before anything is sent, so
	// a bad value never leaves an email out with no way to fix the form.
	Priority   string  `json:"priority"`   // "" = normal
	ProjectID  *int64  `json:"project_id"` // nil = the mailbox's project
	GroupID    *int64  `json:"group_id"`   // implies its project
	AssigneeID int64   `json:"assignee_id"`
	TagIDs     []int64 `json:"tag_ids"`
}

// ErrPropertiesUnsaved: the email went out and its ticket exists, but its
// properties could not be applied (someone removed the group or the agent in
// between). Not a failed send: sending again would mail the customer twice.
type ErrPropertiesUnsaved struct{ Err error }

func (e *ErrPropertiesUnsaved) Error() string {
	return "the email was sent, but the ticket's properties were not saved: " + e.Err.Error()
}
func (e *ErrPropertiesUnsaved) Unwrap() error { return e.Err }

// checkProperties refuses what updateTicketTx and setTagTx would refuse.
func (in ComposeInput) checkProperties(ctx context.Context, s *Service, mb *Mailbox) error {
	if in.Priority != "" && !validPriority[in.Priority] {
		return fmt.Errorf("%w: unknown priority %q", ErrInvalidPatch, in.Priority)
	}
	project := mb.ProjectID
	if in.ProjectID != nil {
		var ok bool
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM ticket_projects WHERE id=$1)`, *in.ProjectID).Scan(&ok); err != nil {
			return err
		}
		if !ok || !access.AllowsIn(ctx, access.Tickets, *in.ProjectID) {
			return fmt.Errorf("%w: unknown client", ErrInvalidPatch)
		}
		project = in.ProjectID
	}
	if in.GroupID != nil && *in.GroupID != 0 {
		var gp int64
		err := s.DB.QueryRow(ctx, `SELECT project_id FROM ticket_groups WHERE id=$1`, *in.GroupID).Scan(&gp)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err != nil || !access.AllowsIn(ctx, access.Tickets, gp) {
			return fmt.Errorf("%w: unknown group", ErrInvalidPatch)
		}
		if in.ProjectID != nil && gp != *in.ProjectID {
			return fmt.Errorf("%w: that group belongs to another client", ErrInvalidPatch)
		}
		project = &gp
	}
	if in.AssigneeID < 0 {
		return fmt.Errorf("%w: unknown person", ErrInvalidPatch)
	}
	if in.AssigneeID > 0 {
		if _, err := auth.Assignee(ctx, s.DB, in.AssigneeID, access.Tickets, project); err != nil {
			return err
		}
	}
	if len(in.TagIDs) > 0 {
		var missing int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM unnest($1::bigint[]) x WHERE NOT EXISTS (SELECT 1 FROM tags WHERE id = x)`, in.TagIDs).Scan(&missing); err != nil {
			return err
		}
		if missing > 0 {
			return fmt.Errorf("%w: a tag no longer exists", ErrInvalidPatch)
		}
	}
	return nil
}

// applyProperties sets them on the new ticket in one go, as the sender's own
// change: history, update rules and the assignee's notification all follow.
func (in ComposeInput) applyProperties(ctx context.Context, s *Service, id int64) error {
	p := TicketPatch{ProjectID: in.ProjectID, GroupID: in.GroupID}
	if in.Priority != "" && in.Priority != "normal" {
		p.Priority = &in.Priority
	}
	if in.AssigneeID > 0 {
		p.AssigneeID = &in.AssigneeID
	}
	if p.ProjectID == nil && p.GroupID == nil && p.Priority == nil && p.AssigneeID == nil && len(in.TagIDs) == 0 {
		return nil
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		return withEvents(ctx, tx, id, performerOf(ctx), nil, func() error {
			if err := s.updateTicketTx(ctx, tx, id, p); err != nil {
				return err
			}
			for _, tag := range in.TagIDs {
				if err := setTagTx(ctx, tx, id, tag, true); err != nil {
					return err
				}
			}
			return nil
		})
	})
}

// Compose sends a brand-new email and opens a ticket for the conversation
// (status pending: waiting on them). Their reply threads back into it. With
// an ErrPropertiesUnsaved error the returned ticket id is valid.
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
	replyFrom, owner, route := "", mb.ProjectID, mb.routeFor(nil)
	defaults := in.ProjectID == nil && in.GroupID == nil
	if in.From != "" && !strings.EqualFold(in.From, mb.Email) {
		al := mb.alias(in.From)
		if al == nil {
			return 0, fmt.Errorf("%w: %s is not an address of this mailbox", ErrInvalidPatch, in.From)
		}
		replyFrom, route = al.Email, mb.routeFor(al)
		// Mail from a client's alias belongs to that client unless chosen otherwise.
		if al.ProjectID != nil {
			owner = al.ProjectID
			if in.ProjectID == nil && in.GroupID == nil {
				in.ProjectID = al.ProjectID
			}
		}
	}
	if defaults { // the address's own group, as for mail coming in
		if in.GroupID, err = route.group(ctx, s.DB, owner); err != nil {
			return 0, err
		}
	}
	if ids, limited := access.LimitFor(ctx, access.Tickets); limited && (owner == nil || !slices.Contains(ids, *owner)) {
		return 0, fmt.Errorf("%w: you cannot send from this address; its tickets belong to a client you do not have", ErrInvalidPatch)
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
	if err := in.checkProperties(ctx, s, mb); err != nil {
		return 0, err
	}
	flagged, err := s.checkBounced(ctx, in.SendToBounced, to, cc, bcc)
	if err != nil {
		return 0, err
	}
	sm, err := s.send(ctx, outgoing{mb: mb, from: mb.fromAddress(replyFrom), to: to, cc: cc, bcc: bcc, subject: subject, body: in.Body, markdown: true, attachmentIDs: in.AttachmentIDs, byAgent: true})
	if err != nil {
		return 0, err
	}
	var ticketID int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, unread,
			message_count, last_message_at, last_outbound_at, follow_up_at, created_at, project_id, source, reply_from)
			VALUES ($1,$2,$3,$4,'pending',false,1,$5,$5,$6,$5,$7,'outbound',$8) RETURNING id`,
			mb.ID, subject, to[0].Email, to[0].Name, sm.at, followUpAt(sm.at, in.FollowUpDays), mb.ProjectID, replyFrom).Scan(&ticketID); err != nil {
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
	if err := in.applyProperties(ctx, s, ticketID); err != nil {
		slog.Error("new ticket sent but its properties were not saved", "ticket", ticketID, "err", err)
		return ticketID, &ErrPropertiesUnsaved{Err: err}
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
