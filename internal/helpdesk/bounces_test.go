package helpdesk

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func crlf(s string) []byte { return []byte(strings.ReplaceAll(s, "\n", "\r\n")) }

// Gmail-style DSN: multipart/report with a delivery-status part.
func gmailDSN(rcpt, original string) string {
	return `From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>
To: support@acme.io
Subject: Delivery Status Notification (Failure)
Message-ID: <dsn-` + rcpt + `@mx.google.com>
Date: ` + time.Now().UTC().Format(time.RFC1123Z) + `
Auto-Submitted: auto-replied
MIME-Version: 1.0
Content-Type: multipart/report; report-type=delivery-status; boundary="RPT"

--RPT
Content-Type: text/plain; charset=UTF-8

Address not found

Your message wasn't delivered to ` + rcpt + ` because the address couldn't be found.

--RPT
Content-Type: message/delivery-status

Reporting-MTA: dns; googlemail.com
Arrival-Date: Wed, 09 Dec 2026 10:00:00 -0800

Final-Recipient: rfc822; ` + rcpt + `
Action: failed
Status: 5.1.1
Remote-MTA: dns; mx.customer.io.
Diagnostic-Code: smtp; 550-5.1.1 The email account that you tried to reach does
 not exist.

--RPT
Content-Type: text/rfc822-headers

From: support@acme.io
To: ` + rcpt + `
Subject: Re: Help
Message-ID: ` + original + `

--RPT--
`
}

func TestParseBounces(t *testing.T) {
	p, err := Parse(crlf(gmailDSN("gone@customer.io", "<orig1@acme.io>")))
	if err != nil {
		t.Fatal(err)
	}
	b := p.Bounce
	if b == nil || !b.Permanent || b.Status != "5.1.1" || !slices.Equal(b.Recipients, []string{"gone@customer.io"}) {
		t.Fatalf("gmail dsn: %+v", b)
	}
	if !strings.Contains(b.Reason, "does not exist") || !slices.Contains(b.Original, "orig1@acme.io") {
		t.Fatalf("gmail reason/original: %+v", b)
	}

	// Exim without a DSN part: X-Failed-Recipients and a plain body.
	exim := `From: Mail Delivery System <Mailer-Daemon@mx.host.net>
To: support@acme.io
Subject: Mail delivery failed: returning message to sender
Message-ID: <exim1@mx.host.net>
X-Failed-Recipients: nobody@host.net
Date: Wed, 09 Dec 2026 10:00:00 +0000

This message was created automatically by mail delivery software.

A message that you sent could not be delivered to one or more of its
recipients. This is a permanent error. The following address(es) failed:

  nobody@host.net
    550 5.1.1 <nobody@host.net>: Recipient address rejected: User unknown

------ This is a copy of the message, including all the headers. ------

Message-ID: <orig2@acme.io>
From: support@acme.io
To: nobody@host.net
Subject: Re: Order
`
	p, _ = Parse(crlf(exim))
	if p.Bounce == nil || !p.Bounce.Permanent || !slices.Equal(p.Bounce.Recipients, []string{"nobody@host.net"}) ||
		!slices.Contains(p.Bounce.Original, "orig2@acme.io") {
		t.Fatalf("exim: %+v", p.Bounce)
	}

	// A delay warning is not a hard bounce.
	delay := strings.Replace(strings.Replace(gmailDSN("slow@customer.io", "<orig3@acme.io>"), "Status: 5.1.1", "Status: 4.4.7", 1),
		"Action: failed", "Action: delayed", 1)
	p, _ = Parse(crlf(delay))
	if p.Bounce == nil || p.Bounce.Permanent {
		t.Fatalf("delay: %+v", p.Bounce)
	}

	// Ordinary mail that talks about bounces is not one.
	p, _ = Parse(crlf("From: Ravi <ravi@customer.io>\nTo: support@acme.io\nSubject: Undelivered mail question\nMessage-ID: <q@customer.io>\n\nWhy did my mail bounce? 550 5.1.1\n"))
	if p.Bounce != nil {
		t.Fatalf("false positive: %+v", p.Bounce)
	}
}

func TestCustomerNoticesAndBounces(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_notices")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	var mu sync.Mutex
	var outbox []sent
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock },
		SMTP: func(_ context.Context, _ *Mailbox, _, from string, rcpts []string, raw []byte) error {
			mu.Lock()
			defer mu.Unlock()
			outbox = append(outbox, sent{from, rcpts, raw})
			return nil
		}}
	pw := "pw"
	mb, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", DisplayName: "Acme Support", Password: &pw})
	other, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "sales@acme.io", DisplayName: "Acme Sales", Password: &pw})

	n := 0
	inbound := func(m *Mailbox, from, subject string, at time.Time, extra string) int64 {
		n++
		raw := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\nMessage-ID: <in%d@customer.io>\r\nDate: %s\r\n%s\r\nhello\r\n",
			from, m.Email, subject, n, at.Format(time.RFC1123Z), extra)
		res, err := svc.Ingest(ctx, m, int64(n), []byte(raw), IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return res.TicketID
	}
	queued := func(ticket int64, event string) (state, note string) {
		pool.QueryRow(ctx, `SELECT state, note FROM customer_notices WHERE ticket_id=$1 AND event=$2 ORDER BY id DESC LIMIT 1`, ticket, event).Scan(&state, &note)
		return
	}
	send := func() int {
		c, err := svc.SendNotices(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	lastMail := func() string {
		mu.Lock()
		defer mu.Unlock()
		if len(outbox) == 0 {
			return ""
		}
		return string(outbox[len(outbox)-1].raw)
	}

	// A new workspace acknowledges by default, but never mail sent before
	// the mailbox was connected.
	tpls, err := svc.NoticeTemplates(ctx)
	if err != nil || len(tpls) == 0 || tpls[0].Event != "ack" || !tpls[0].Enabled {
		t.Fatalf("ack should start on: %+v %v", tpls, err)
	}
	if s, _ := queued(inbound(mb, "old@customer.io", "From before", clock.Add(-time.Hour), ""), "ack"); s != "" {
		t.Fatalf("acknowledged mail from before the mailbox: %q", s)
	}
	off := false
	if err := svc.UpdateNotice(ctx, "ack", NoticeInput{Enabled: &off}); err != nil {
		t.Fatal(err)
	}

	// Off: nothing is queued.
	t1 := inbound(mb, "Ravi Kumar <ravi@customer.io>", "Login broken", clock, "")
	if s, _ := queued(t1, "ack"); s != "" || send() != 0 {
		t.Fatalf("notice while off: %q", s)
	}

	// Placeholders are checked.
	bad := "Hi {{customer.nickname}}"
	if err := svc.UpdateNotice(ctx, "ack", NoticeInput{Body: &bad}); err == nil {
		t.Fatal("unknown placeholder accepted")
	}
	if err := svc.UpdateNotice(ctx, "nope", NoticeInput{}); !errors.Is(err, httpx.ErrNotFound) {
		t.Fatalf("unknown event: %v", err)
	}

	on := true
	if err := svc.UpdateNotice(ctx, "ack", NoticeInput{Enabled: &on}); err != nil {
		t.Fatal(err)
	}
	t2 := inbound(mb, "Ravi Kumar <ravi@customer.io>", "Invoice {{requester.email}}", clock, "")
	if s, _ := queued(t2, "ack"); s != "pending" {
		t.Fatalf("ack not queued: %q", s)
	}
	if c := send(); c != 1 {
		t.Fatalf("sent %d", c)
	}
	mail := lastMail()
	if !strings.Contains(mail, "Hi Ravi,") || !strings.Contains(mail, fmt.Sprintf("ticket #%d", t2)) || strings.Contains(mail, "{{ticket") ||
		!strings.Contains(mail, "Invoice {{requester.email}}") || !strings.Contains(mail, "In-Reply-To: <in3@customer.io>") {
		t.Fatalf("ack mail:\n%s", mail)
	}
	d, _ := svc.GetTicket(ctx, t2, false)
	last := d.Messages[len(d.Messages)-1]
	if last.Kind != "notice" || last.Direction != "out" || d.Ticket.Status != "new" || d.Ticket.MessageCount != 2 {
		t.Fatalf("notice record: kind=%q dir=%q status=%q count=%d", last.Kind, last.Direction, d.Ticket.Status, d.Ticket.MessageCount)
	}
	var respondedAt *time.Time
	if err := pool.QueryRow(ctx, `SELECT first_responded_at FROM tickets WHERE id=$1`, t2).Scan(&respondedAt); err != nil {
		t.Fatal(err)
	}
	if respondedAt != nil {
		t.Fatal("an automatic email counted as the first response")
	}
	if s, _ := queued(t2, "ack"); s != "sent" {
		t.Fatalf("state %q", s)
	}

	// A follow-up in the same thread is not acknowledged again.
	n++
	raw := fmt.Sprintf("From: ravi@customer.io\r\nTo: support@acme.io\r\nSubject: Re: Invoice\r\nMessage-ID: <in%d@customer.io>\r\nIn-Reply-To: <in3@customer.io>\r\nDate: %s\r\n\r\nmore\r\n", n, clock.Format(time.RFC1123Z))
	svc.Ingest(ctx, mb, int64(n), []byte(raw), IngestOptions{})
	if send() != 0 {
		t.Fatal("follow-up acknowledged")
	}

	// Old mail from a backfill, automated mail and our own address get nothing.
	old := inbound(mb, "Old <old@customer.io>", "Ancient", clock.Add(-72*time.Hour), "")
	if s, _ := queued(old, "ack"); s != "" {
		t.Fatalf("backfill acknowledged: %q", s)
	}
	auto := inbound(mb, "Bot <bot@customer.io>", "Out of office", clock, "Auto-Submitted: auto-replied\r\n")
	send()
	if s, note := queued(auto, "ack"); s != "skipped" || note != "automated mail" {
		t.Fatalf("automated: %q %q", s, note)
	}

	// Mailbox choices: Off sends nothing, Custom uses its own words.
	if err := svc.UpdateNotice(ctx, "ack", NoticeInput{Mailboxes: []MailboxNotice{{MailboxID: other.ID, Mode: "off"}}}); err != nil {
		t.Fatal(err)
	}
	if s, _ := queued(inbound(other, "a@customer.io", "Quote", clock, ""), "ack"); s != "" {
		t.Fatal("mailbox off still queued")
	}
	if err := svc.UpdateNotice(ctx, "ack", NoticeInput{Mailboxes: []MailboxNotice{{MailboxID: other.ID, Mode: "custom", Subject: "Sales got it"}}}); err == nil {
		t.Fatal("custom without body accepted")
	}
	if err := svc.UpdateNotice(ctx, "ack", NoticeInput{Mailboxes: []MailboxNotice{{MailboxID: other.ID, Mode: "custom",
		Subject: "Sales got #{{ticket.id}}", Body: "Thanks {{requester.first_name}}, from {{mailbox.name}}."}}}); err != nil {
		t.Fatal(err)
	}
	q := inbound(other, "Meera <meera@customer.io>", "Pricing", clock, "")
	send()
	if mail := lastMail(); !strings.Contains(mail, fmt.Sprintf("Subject: Sales got #%d", q)) || !strings.Contains(mail, "Thanks Meera, from Acme Sales.") {
		t.Fatalf("custom mail:\n%s", mail)
	}
	list, _ := svc.NoticeTemplates(ctx)
	if len(list) != 3 || list[0].Event != "ack" || !list[0].Enabled || list[0].Sent30d != 2 || len(list[0].Mailboxes) != 2 || list[0].Mailboxes[1].Mode != "custom" {
		t.Fatalf("templates: %+v", list[0])
	}
	// The event switch is the master switch, custom mailboxes included.
	off = false
	svc.UpdateNotice(ctx, "ack", NoticeInput{Enabled: &off})
	if s, _ := queued(inbound(other, "z@customer.io", "Later", clock, ""), "ack"); s != "" {
		t.Fatal("custom sent while the event is off")
	}

	// Resolved: only when a person resolves, and not if it reopened first.
	resolved, open := "resolved", "open"
	svc.UpdateNotice(ctx, "resolved", NoticeInput{Enabled: &on})
	if _, err := svc.UpdateTicket(ctx, t1, TicketPatch{Status: &resolved}); err != nil {
		t.Fatal(err)
	}
	send()
	if mail := lastMail(); !strings.Contains(mail, "Subject: Your request has been resolved: Login broken") {
		t.Fatalf("resolved mail:\n%s", mail)
	}
	svc.UpdateTicket(ctx, t1, TicketPatch{Status: &open})
	svc.UpdateTicket(ctx, t1, TicketPatch{Status: &resolved})
	svc.UpdateTicket(ctx, t1, TicketPatch{Status: &open})
	send()
	if s, note := queued(t1, "resolved"); s != "skipped" || note != "status changed to open" {
		t.Fatalf("reopened: %q %q", s, note)
	}

	// A bounce threads into the ticket it answers, flags the address and
	// leaves the ticket alone.
	var ackID string
	pool.QueryRow(ctx, `SELECT message_id FROM messages WHERE ticket_id=$1 AND kind='notice'`, t2).Scan(&ackID)
	before, _ := svc.GetTicket(ctx, t2, false)
	res, err := svc.Ingest(ctx, mb, 900, crlf(gmailDSN("ravi@customer.io", "<"+ackID+">")), IngestOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if res.Created || res.TicketID != t2 {
		t.Fatalf("bounce threading: %+v", res)
	}
	d, _ = svc.GetTicket(ctx, t2, false)
	last = d.Messages[len(d.Messages)-1]
	if last.Kind != "bounce" || last.Bounce == nil || last.Bounce.Status != "5.1.1" || d.Ticket.Status != before.Ticket.Status || !d.Ticket.Unread {
		t.Fatalf("bounce on ticket: kind=%q bounce=%+v status=%q", last.Kind, last.Bounce, d.Ticket.Status)
	}
	if len(d.Bounced) != 1 || d.Bounced[0].Email != "ravi@customer.io" || d.Bounced[0].TicketID == nil || *d.Bounced[0].TicketID != t2 {
		t.Fatalf("flags: %+v", d.Bounced)
	}

	// Replying asks for confirmation, and the reply does not thread under the bounce.
	_, err = svc.Reply(ctx, t2, ReplyInput{Body: "Is this the right address?"})
	var be *ErrBouncedRecipient
	if !errors.As(err, &be) || len(be.Addresses) != 1 {
		t.Fatalf("reply to bounced: %v", err)
	}
	if _, err := svc.Reply(ctx, t2, ReplyInput{Body: "Trying again", SendToBounced: true}); err != nil {
		t.Fatal(err)
	}
	if mail := lastMail(); strings.Contains(mail, "dsn-ravi") {
		t.Fatalf("reply threaded under the bounce:\n%s", mail)
	}
	_, err = svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, To: []string{"RAVI@customer.io"}, Subject: "New", Body: "x"})
	if !errors.As(err, &be) {
		t.Fatalf("compose to bounced: %v", err)
	}

	// Automatic emails skip a bounced address.
	svc.UpdateNotice(ctx, "ack", NoticeInput{Enabled: &on})
	t3 := inbound(mb, "Ravi <ravi@customer.io>", "Another", clock, "")
	send()
	if s, note := queued(t3, "ack"); s != "skipped" || !strings.HasPrefix(note, "address bounced") {
		t.Fatalf("ack to bounced: %q %q", s, note)
	}

	// Marked fixed: the warning goes, a new bounce brings it back.
	if err := svc.ClearBounce(ctx, "Ravi@customer.io"); err != nil {
		t.Fatal(err)
	}
	if err := svc.ClearBounce(ctx, "ravi@customer.io"); !errors.Is(err, httpx.ErrNotFound) {
		t.Fatalf("clear twice: %v", err)
	}
	if b, _ := svc.Bounced(ctx, []string{"ravi@customer.io"}); len(b) != 0 {
		t.Fatalf("still flagged: %+v", b)
	}
	svc.Ingest(ctx, mb, 901, crlf(strings.Replace(gmailDSN("ravi@customer.io", "<"+ackID+">"), "<dsn-", "<dsn2-", 1)), IngestOptions{})
	if b, _ := svc.Bounced(ctx, []string{"ravi@customer.io"}); len(b) != 1 || b[0].Bounces != 2 {
		t.Fatalf("re-flag: %+v", b)
	}

	// A bounce we cannot place opens an automated ticket and still flags.
	res, _ = svc.Ingest(ctx, mb, 902, crlf(gmailDSN("lost@customer.io", "<unknown@acme.io>")), IngestOptions{})
	d, _ = svc.GetTicket(ctx, res.TicketID, false)
	if !res.Created || !d.Ticket.Automated || len(d.Bounced) != 1 || d.Bounced[0].Email != "lost@customer.io" {
		t.Fatalf("unplaced bounce: %+v %+v", res, d.Bounced)
	}
	if s, _ := queued(res.TicketID, "ack"); s != "" {
		t.Fatal("bounce acknowledged")
	}
	// A delay is shown but does not flag.
	delay := strings.Replace(strings.Replace(gmailDSN("slow@customer.io", "<"+ackID+">"), "Status: 5.1.1", "Status: 4.4.7", 1), "<dsn-", "<dsn3-", 1)
	svc.Ingest(ctx, mb, 903, crlf(delay), IngestOptions{})
	if b, _ := svc.Bounced(ctx, []string{"slow@customer.io"}); len(b) != 0 {
		t.Fatalf("delay flagged: %+v", b)
	}
}
