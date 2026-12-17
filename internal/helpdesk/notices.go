package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// ackMaxAge keeps a mailbox backfill from acknowledging old mail.
const ackMaxAge = 48 * time.Hour

// ackGrace allows for a sender's clock running behind when deciding whether
// mail arrived after its mailbox was connected.
const ackGrace = 10 * time.Minute

// Customer notification events, in the order Settings shows them.
var noticeEvents = []string{"ack", "resolved", "closed"}

var noticeLabel = map[string]string{"ack": "New ticket acknowledgement", "resolved": "Ticket resolved", "closed": "Ticket closed", "rule": "Automation rule email"}

// NoticeTemplate is an event's default email.
type NoticeTemplate struct {
	Event     string            `json:"event"`
	Label     string            `json:"label"`
	Enabled   bool              `json:"enabled"`
	Subject   string            `json:"subject"`
	Body      string            `json:"body"`
	Mailboxes []MailboxNotice   `json:"mailboxes"`
	Sent30d   int               `json:"sent_30d"`
	UpdatedAt time.Time         `json:"updated_at"`
	Vars      map[string]string `json:"vars,omitempty"`
}

// MailboxNotice is one mailbox's choice for an event.
type MailboxNotice struct {
	MailboxID int64  `json:"mailbox_id"`
	Email     string `json:"email"`
	Name      string `json:"name"`
	Mode      string `json:"mode"` // default | custom | off
	Subject   string `json:"subject"`
	Body      string `json:"body"`
}

// templateVars are the placeholders a notification can use.
var templateVars = map[string]string{
	"{{ticket.id}}": "Ticket number", "{{ticket.subject}}": "Ticket subject", "{{requester.name}}": "Customer's name",
	"{{requester.first_name}}": "Customer's first name", "{{requester.email}}": "Customer's email", "{{mailbox.name}}": "Mailbox name",
	"{{mailbox.email}}": "Mailbox address", "{{org.name}}": "Company name",
}

func noticeErr(msg string) error { return httpx.NewError(http.StatusBadRequest, "invalid_notice", msg) }

func checkTemplate(subject, body string) error {
	if strings.TrimSpace(subject) == "" || len([]rune(subject)) > 300 {
		return noticeErr("Subject must be 1–300 characters.")
	}
	if strings.TrimSpace(body) == "" || len(body) > 20000 {
		return noticeErr("Write the email (up to 20,000 characters).")
	}
	if err := checkPlaceholders(subject); err != nil {
		return err
	}
	return checkPlaceholders(body)
}

// checkPlaceholders refuses unknown or unclosed {{…}} placeholders.
func checkPlaceholders(t string) error {
	{
		rest := t
		for {
			i := strings.Index(rest, "{{")
			if i < 0 {
				break
			}
			j := strings.Index(rest[i:], "}}")
			if j < 0 {
				return noticeErr("A placeholder is missing its closing }}.")
			}
			ph := rest[i : i+j+2]
			if _, ok := templateVars[ph]; !ok {
				return noticeErr("Unknown placeholder " + ph + ".")
			}
			rest = rest[i+j+2:]
		}
	}
	return nil
}

// NoticeTemplates lists the events with their defaults and every mailbox's choice.
func (s *Service) NoticeTemplates(ctx context.Context) ([]NoticeTemplate, error) {
	rows, err := s.DB.Query(ctx, `SELECT n.event, n.enabled, n.subject, n.body, n.updated_at,
		(SELECT count(*) FROM customer_notices c WHERE c.event = n.event AND c.state='sent' AND c.sent_at > now() - interval '30 days')::int
		FROM notification_templates n`)
	if err != nil {
		return nil, err
	}
	byEvent := map[string]NoticeTemplate{}
	for rows.Next() {
		var t NoticeTemplate
		if err := rows.Scan(&t.Event, &t.Enabled, &t.Subject, &t.Body, &t.UpdatedAt, &t.Sent30d); err != nil {
			rows.Close()
			return nil, err
		}
		t.Label = noticeLabel[t.Event]
		t.Mailboxes = []MailboxNotice{}
		byEvent[t.Event] = t
	}
	rows.Close()
	mrows, err := s.DB.Query(ctx, `SELECT m.id, m.email, m.display_name, e.event, coalesce(mn.mode, 'default'), coalesce(mn.subject, ''), coalesce(mn.body, '')
		FROM mailboxes m CROSS JOIN notification_templates e
		LEFT JOIN mailbox_notifications mn ON mn.mailbox_id = m.id AND mn.event = e.event ORDER BY m.id`)
	if err != nil {
		return nil, err
	}
	defer mrows.Close()
	for mrows.Next() {
		var mn MailboxNotice
		var ev string
		if err := mrows.Scan(&mn.MailboxID, &mn.Email, &mn.Name, &ev, &mn.Mode, &mn.Subject, &mn.Body); err != nil {
			return nil, err
		}
		t := byEvent[ev]
		t.Mailboxes = append(t.Mailboxes, mn)
		byEvent[ev] = t
	}
	out := []NoticeTemplate{}
	for _, e := range noticeEvents {
		if t, ok := byEvent[e]; ok {
			out = append(out, t)
		}
	}
	return out, mrows.Err()
}

// NoticeInput updates an event's default and, optionally, mailbox choices.
type NoticeInput struct {
	Enabled   *bool           `json:"enabled"`
	Subject   *string         `json:"subject"`
	Body      *string         `json:"body"`
	Mailboxes []MailboxNotice `json:"mailboxes"`
}

func (s *Service) UpdateNotice(ctx context.Context, event string, in NoticeInput) error {
	if !slices.Contains(noticeEvents, event) {
		return httpx.ErrNotFound
	}
	var subject, body string
	var enabled bool
	if err := s.DB.QueryRow(ctx, `SELECT enabled, subject, body FROM notification_templates WHERE event=$1`, event).Scan(&enabled, &subject, &body); err != nil {
		return err
	}
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	if in.Subject != nil {
		subject = strings.TrimSpace(*in.Subject)
	}
	if in.Body != nil {
		body = strings.TrimSpace(*in.Body)
	}
	if err := checkTemplate(subject, body); err != nil {
		return err
	}
	for _, m := range in.Mailboxes {
		if m.Mode != "default" && m.Mode != "custom" && m.Mode != "off" {
			return noticeErr("Each mailbox uses the default, its own email or none.")
		}
		if m.Mode == "custom" {
			if err := checkTemplate(m.Subject, m.Body); err != nil {
				return noticeErr(m.Email + ": " + err.Error())
			}
		}
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE notification_templates SET enabled=$2, subject=$3, body=$4, updated_at=now() WHERE event=$1`, event, enabled, subject, body); err != nil {
			return err
		}
		for _, m := range in.Mailboxes {
			tag, err := tx.Exec(ctx, `INSERT INTO mailbox_notifications (mailbox_id, event, mode, subject, body)
				SELECT $1, $2, $3, $4, $5 WHERE EXISTS (SELECT 1 FROM mailboxes WHERE id=$1)
				ON CONFLICT (mailbox_id, event) DO UPDATE SET mode=EXCLUDED.mode, subject=EXCLUDED.subject, body=EXCLUDED.body, updated_at=now()`,
				m.MailboxID, event, m.Mode, strings.TrimSpace(m.Subject), strings.TrimSpace(m.Body))
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return noticeErr("A mailbox no longer exists. Reload and try again.")
			}
		}
		return activity.Record(ctx, tx, "settings", 0, "notification_updated", map[string]any{"event": event, "enabled": enabled})
	})
}

// effectiveTemplate is what a mailbox sends for an event (ok=false: nothing).
func effectiveTemplate(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, mailboxID int64, event string) (subject, body string, ok bool, err error) {
	var enabled bool
	var mode, msub, mbody string
	err = q.QueryRow(ctx, `SELECT n.enabled, n.subject, n.body, coalesce(mn.mode, 'default'), coalesce(mn.subject, ''), coalesce(mn.body, '')
		FROM notification_templates n LEFT JOIN mailbox_notifications mn ON mn.event = n.event AND mn.mailbox_id = $1 WHERE n.event = $2`,
		mailboxID, event).Scan(&enabled, &subject, &body, &mode, &msub, &mbody)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, err
	}
	switch mode {
	case "off":
		return "", "", false, nil
	case "custom":
		return msub, mbody, enabled, nil // the event's switch is the master switch
	}
	return subject, body, enabled, nil
}

// fillTemplate replaces placeholders with the ticket's values.
// One pass, so a value that itself looks like a placeholder stays as is.
func fillTemplate(t string, vals map[string]string) string {
	pairs := make([]string, 0, 2*len(vals))
	for k, v := range vals {
		pairs = append(pairs, k, v)
	}
	return strings.NewReplacer(pairs...).Replace(t)
}

func firstName(name, email string) string {
	if f := strings.Fields(name); len(f) > 0 {
		return f[0]
	}
	if email != "" {
		return "there"
	}
	return ""
}

// queueNotice records that a customer email should go out for a ticket
// event, if the ticket's mailbox sends one. The runner delivers it.
func queueNotice(ctx context.Context, tx pgx.Tx, ticketID int64, event string) error {
	var mailboxID int64
	if err := tx.QueryRow(ctx, `SELECT mailbox_id FROM tickets WHERE id=$1`, ticketID).Scan(&mailboxID); err != nil {
		return err
	}
	if _, _, ok, err := effectiveTemplate(ctx, tx, mailboxID, event); err != nil || !ok {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO customer_notices (ticket_id, event) VALUES ($1, $2) ON CONFLICT DO NOTHING`, ticketID, event)
	return err
}

// SendNotices delivers queued customer emails from each ticket's mailbox,
// threaded under the ticket's last message, and stores them on the ticket
// (kind "notice"). They are not responses: SLA clocks keep running.
func (s *Service) SendNotices(ctx context.Context) (int, error) {
	rows, err := s.DB.Query(ctx, `SELECT c.id, c.ticket_id, c.event, c.attempts FROM customer_notices c WHERE c.state='pending' ORDER BY c.id LIMIT 50`)
	if err != nil {
		return 0, err
	}
	type job struct {
		id, ticket int64
		event      string
		attempts   int
	}
	jobs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (job, error) {
		var j job
		err := r.Scan(&j.id, &j.ticket, &j.event, &j.attempts)
		return j, err
	})
	if err != nil {
		return 0, err
	}
	org := ""
	if s.Settings != nil {
		org = s.Settings.OrgName(ctx)
	}
	sent := 0
	for _, j := range jobs {
		note, err := s.sendNotice(ctx, j.id, j.ticket, j.event, org)
		state := "sent"
		switch {
		case err != nil && j.attempts+1 >= 5:
			state, note = "failed", err.Error()
		case err != nil:
			state, note = "pending", err.Error()
		case note != "":
			state = "skipped"
		}
		if len(note) > 300 {
			note = note[:300]
		}
		if _, uerr := s.DB.Exec(ctx, `UPDATE customer_notices SET state=$2, attempts=attempts+1, note=$3,
			sent_at = CASE WHEN $2='sent' THEN now() ELSE sent_at END WHERE id=$1`, j.id, state, note); uerr != nil {
			return sent, uerr
		}
		if state == "sent" {
			sent++
		} else if err != nil {
			slog.Warn("customer notice failed", "ticket", j.ticket, "event", j.event, "err", err)
		}
	}
	return sent, nil
}

// sendNotice sends one notice; a non-empty note means it was skipped on purpose.
func (s *Service) sendNotice(ctx context.Context, noticeID, ticketID int64, event, org string) (string, error) {
	var mailboxID int64
	var subject, reqEmail, reqName, status, replyFrom string
	var automated, trashed bool
	if err := s.DB.QueryRow(ctx, `SELECT mailbox_id, subject, requester_email, requester_name, status, automated, deleted_at IS NOT NULL, reply_from FROM tickets WHERE id=$1`, ticketID).
		Scan(&mailboxID, &subject, &reqEmail, &reqName, &status, &automated, &trashed, &replyFrom); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "ticket deleted", nil
		}
		return "", err
	}
	if trashed {
		return "ticket is in Trash", nil
	}
	if status == "spam" {
		return "ticket is spam", nil
	}
	if (event == "ack" || event == "rule") && automated {
		return "automated mail", nil
	}
	if event != "ack" && event != "rule" && status != event {
		return "status changed to " + status, nil // reopened before the runner got to it
	}
	if b, _ := s.bouncedOne(ctx, reqEmail); b != nil {
		return "address bounced: " + b.Reason, nil
	}
	var tsub, tbody string
	if event == "rule" {
		// Written in an automation rule; a deleted rule takes its mail with it.
		var ruleID *int64
		if err := s.DB.QueryRow(ctx, `SELECT subject, body, rule_id FROM customer_notices WHERE id=$1`, noticeID).Scan(&tsub, &tbody, &ruleID); err != nil {
			return "", err
		}
		if ruleID == nil {
			return "rule deleted", nil
		}
	} else {
		var ok bool
		var err error
		tsub, tbody, ok, err = effectiveTemplate(ctx, s.DB, mailboxID, event)
		if err != nil {
			return "", err
		}
		if !ok {
			return "turned off", nil
		}
	}
	mb, err := s.Mailbox(ctx, mailboxID)
	if err != nil {
		return "", err
	}
	if mb.owns(reqEmail) {
		return "our own address", nil
	}
	from := mb.fromAddress(replyFrom)
	if org == "" {
		org = from.Name
	}
	mbName := from.Name
	if mbName == "" {
		mbName = from.Email
	}
	vals := map[string]string{
		"{{ticket.id}}": fmt.Sprint(ticketID), "{{ticket.subject}}": subject, "{{requester.name}}": reqName,
		"{{requester.first_name}}": firstName(reqName, reqEmail), "{{requester.email}}": reqEmail,
		"{{mailbox.name}}": mbName, "{{mailbox.email}}": from.Email, "{{org.name}}": org,
	}
	// Thread under the latest message so the customer's reply lands here.
	var inReplyTo string
	var refs []string
	_ = s.DB.QueryRow(ctx, `SELECT coalesce(message_id, ''), coalesce(refs, '{}') FROM messages WHERE ticket_id=$1 AND direction <> 'note' AND kind NOT IN ('bounce','forward','forward_reply') AND message_id <> ''
		ORDER BY sent_at DESC, id DESC LIMIT 1`, ticketID).Scan(&inReplyTo, &refs)
	if inReplyTo != "" {
		refs = append(refs, inReplyTo)
	}
	to := []Address{{Name: reqName, Email: reqEmail}}
	sm, err := s.send(ctx, outgoing{mb: mb, from: from, to: to, subject: fillTemplate(tsub, vals), body: fillTemplate(tbody, vals), inReplyTo: inReplyTo, refs: refs})
	if err != nil {
		return "", err
	}
	// The mail is out: a failure from here on must not send it twice.
	if err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		id, err := recordOutbound(ctx, tx, ticketID, mb, sm)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE messages SET kind='notice', author_id=NULL WHERE id=$1`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE tickets SET message_count = message_count + 1 WHERE id=$1`, ticketID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE customer_notices SET message_id=$2 WHERE id=$1`, noticeID, id); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "notice_sent", map[string]any{"event": noticeLabel[event], "to": reqEmail})
	}); err != nil {
		slog.Error("customer notice sent but not recorded", "ticket", ticketID, "event", event, "err", err)
	}
	return "", nil
}
