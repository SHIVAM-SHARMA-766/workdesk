package helpdesk

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

type literal struct{ *bytes.Reader }

func (l literal) Size() int64 { return l.Reader.Size() }

// fakeIMAP runs an in-memory IMAP server and returns a dialer bound to it.
func fakeIMAP(t *testing.T, user, pass string) (*imapmemserver.User, IMAPDialer) {
	t.Helper()
	mem := imapmemserver.New()
	u := imapmemserver.NewUser(user, pass)
	for _, name := range []string{"INBOX", "[Gmail]/Sent Mail"} {
		if err := u.Create(name, nil); err != nil {
			t.Fatal(err)
		}
	}
	mem.AddUser(u)
	srv := imapserver.New(&imapserver.Options{
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return mem.NewSession(), nil, nil
		},
		Caps:         imap.CapSet{imap.CapIMAP4rev1: {}, imap.CapIMAP4rev2: {}},
		InsecureAuth: true,
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	dial := func(_ context.Context, m *Mailbox, password string) (*imapclient.Client, error) {
		conn, err := net.Dial("tcp", ln.Addr().String())
		if err != nil {
			return nil, err
		}
		c := imapclient.New(conn, nil)
		if err := c.Login(m.Username, password).Wait(); err != nil {
			c.Close()
			return nil, err
		}
		return c, nil
	}
	return u, dial
}

func appendMsg(t *testing.T, u *imapmemserver.User, raw string, at time.Time) {
	t.Helper()
	appendTo(t, u, "INBOX", raw, at)
}

func appendTo(t *testing.T, u *imapmemserver.User, box, raw string, at time.Time) {
	t.Helper()
	raw = strings.ReplaceAll(raw, "\n", "\r\n")
	if _, err := u.Append(box, literal{bytes.NewReader([]byte(raw))}, &imap.AppendOptions{Time: at}); err != nil {
		t.Fatal(err)
	}
}

type sent struct {
	from  string
	rcpts []string
	raw   []byte
}

func TestHelpdeskFlow(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_flow")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)

	clock := time.Now().UTC().Truncate(time.Second)
	imapUser, dial := fakeIMAP(t, "me@gmail.com", "abcdefghijklmnop")
	var mu sync.Mutex
	var outbox []sent
	svc := &Service{
		DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock }, IMAP: dial,
		SMTP: func(_ context.Context, m *Mailbox, pw, from string, rcpts []string, raw []byte) error {
			if pw != "abcdefghijklmnop" {
				return errors.New("bad smtp password")
			}
			mu.Lock()
			defer mu.Unlock()
			outbox = append(outbox, sent{from, rcpts, raw})
			return nil
		},
	}

	pw := "abcd efgh ijkl mnop" // as Google displays it
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "Me@Gmail.com", DisplayName: "Shivam", Password: &pw, Signature: "Shivam"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateMailbox(ctx, MailboxInput{Email: "me@gmail.com", Password: &pw}); err == nil {
		t.Fatal("duplicate mailbox accepted")
	}
	if n, err := svc.TestConnection(ctx, mb); err != nil || n != 0 {
		t.Fatalf("test connection: %d %v", n, err)
	}

	appendMsg(t, imapUser, `From: Old Thread <old@example.com>
To: me@gmail.com
Subject: Ancient
Message-ID: <old1@example.com>
Date: Mon, 02 Nov 2026 10:00:00 +0000

Too old to import.`, clock.AddDate(0, 0, -40))
	appendMsg(t, imapUser, `From: Asha Rao <asha@acme.io>
To: me@gmail.com
Subject: Interview schedule
Message-ID: <a1@acme.io>
Date: `+clock.Add(-2*time.Hour).Format(time.RFC1123Z)+`
Content-Type: multipart/related; boundary="R"

--R
Content-Type: text/html; charset=utf-8

<p>Can you do Friday? Invoice attached later.</p><img src="cid:logo@acme">
--R
Content-Type: image/png
Content-ID: <logo@acme>
Content-Transfer-Encoding: base64

iVBORw0KGgo=
--R--`, clock.Add(-2*time.Hour))
	appendMsg(t, imapUser, `From: News <news@shop.example>
To: me@gmail.com
Subject: 50% off
Message-ID: <n1@shop.example>
List-Unsubscribe: <mailto:unsub@shop.example>
Date: `+clock.Add(-time.Hour).Format(time.RFC1123Z)+`

Sale!`, clock.Add(-time.Hour))

	n, err := svc.SyncMailbox(ctx, mb)
	if err != nil || n != 2 {
		t.Fatalf("first sync: imported %d, err %v (want 2: old mail skipped)", n, err)
	}
	if n, _ := svc.SyncMailbox(ctx, mb); n != 0 {
		t.Fatalf("second sync re-imported %d", n)
	}

	inbox, err := svc.ListTickets(ctx, ListFilter{View: "inbox"})
	if err != nil || len(inbox.Items) != 1 {
		t.Fatalf("inbox: %+v %v", inbox, err)
	}
	tk := inbox.Items[0]
	if tk.RequesterEmail != "asha@acme.io" || tk.Status != "new" || !tk.Unread || !strings.Contains(tk.Snippet, "Friday") {
		t.Fatalf("ticket %+v", tk)
	}
	if upd, _ := svc.ListTickets(ctx, ListFilter{View: "updates"}); len(upd.Items) != 1 || !upd.Items[0].Automated {
		t.Fatalf("newsletter should be in updates: %+v", upd)
	}
	if res, _ := svc.ListTickets(ctx, ListFilter{View: "all", Query: "invoice"}); len(res.Items) != 1 || res.Items[0].ID != tk.ID {
		t.Fatalf("body search failed: %+v", res)
	}

	d, err := svc.GetTicket(ctx, tk.ID, true)
	if err != nil {
		t.Fatal(err)
	}
	if d.Ticket.Unread {
		t.Fatal("opening should mark read")
	}
	att := d.Messages[0].Attachments
	if len(att) != 1 || !att[0].Inline || !strings.Contains(d.Messages[0].HTML, fmt.Sprintf(`src="/api/attachments/%d"`, att[0].ID)) {
		t.Fatalf("inline image not rewritten: %+v %s", att, d.Messages[0].HTML)
	}
	sha, _, _, err := svc.AttachmentFile(ctx, att[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if f, err := svc.Files.Open(sha); err != nil {
		t.Fatal(err)
	} else {
		f.Close()
	}

	// Reply: threaded headers, signature, ticket goes to pending.
	clock = clock.Add(time.Minute)
	if _, err := svc.Reply(ctx, tk.ID, ReplyInput{Body: "Friday 3pm works.", Cc: []string{"hr@acme.io"}}); err != nil {
		t.Fatal(err)
	}
	if len(outbox) != 1 {
		t.Fatalf("outbox %d", len(outbox))
	}
	out, err := Parse(outbox[0].raw)
	if err != nil {
		t.Fatal(err)
	}
	if out.InReplyTo != "a1@acme.io" || len(out.Refs) != 1 || out.Subject != "Re: Interview schedule" ||
		!strings.Contains(out.Text, "Friday 3pm works.\n\n-- \nShivam") || outbox[0].from != "me@gmail.com" ||
		strings.Join(outbox[0].rcpts, ",") != "asha@acme.io,hr@acme.io" {
		t.Fatalf("reply wrong: %+v rcpts=%v\n%s", out, outbox[0].rcpts, outbox[0].raw)
	}
	if d, _ := svc.GetTicket(ctx, tk.ID, false); d.Ticket.Status != "pending" || d.Ticket.MessageCount != 2 {
		t.Fatalf("after reply: %+v", d.Ticket)
	}

	// Her answer threads back via In-Reply-To = our Message-ID and reopens the ticket.
	appendMsg(t, imapUser, `From: Asha Rao <asha@acme.io>
To: me@gmail.com
Subject: Re: Interview schedule
Message-ID: <a2@acme.io>
In-Reply-To: <`+out.MessageID+`>
References: <a1@acme.io> <`+out.MessageID+`>
Date: `+clock.Add(time.Minute).Format(time.RFC1123Z)+`

Booked.`, clock.Add(time.Minute))
	// The same mail delivered twice (e.g. Gmail label copy) must not duplicate.
	appendMsg(t, imapUser, `From: Asha Rao <asha@acme.io>
Subject: Re: Interview schedule
Message-ID: <a2@acme.io>

Booked.`, clock.Add(time.Minute))
	if n, err := svc.SyncMailbox(ctx, mb); err != nil || n != 1 {
		t.Fatalf("third sync imported %d, err %v", n, err)
	}
	d, _ = svc.GetTicket(ctx, tk.ID, false)
	if d.Ticket.Status != "open" || d.Ticket.MessageCount != 3 || !d.Ticket.Unread {
		t.Fatalf("reply did not thread/reopen: %+v", d.Ticket)
	}

	// Sent folder: a reply typed in Gmail itself joins its ticket; unrelated
	// sent mail is ignored, and our own app reply (same Message-ID) is not doubled.
	appendTo(t, imapUser, "[Gmail]/Sent Mail", `From: Shivam <me@gmail.com>
To: asha@acme.io
Subject: Re: Interview schedule
Message-ID: <g1@mail.gmail.com>
In-Reply-To: <a2@acme.io>
References: <a1@acme.io> <a2@acme.io>
Date: `+clock.Add(2*time.Minute).Format(time.RFC1123Z)+`

See you then (sent from Gmail).`, clock.Add(2*time.Minute))
	appendTo(t, imapUser, "[Gmail]/Sent Mail", `From: me@gmail.com
To: friend@example.com
Subject: Weekend?
Message-ID: <g2@mail.gmail.com>
Date: `+clock.Format(time.RFC1123Z)+`

Unrelated.`, clock)
	appendTo(t, imapUser, "[Gmail]/Sent Mail", string(outbox[0].raw), clock)
	mb, _ = svc.Mailbox(ctx, mb.ID)
	if n, err := svc.SyncMailbox(ctx, mb); err != nil || n != 1 {
		t.Fatalf("sent sync imported %d, err %v (want 1)", n, err)
	}
	mb, _ = svc.Mailbox(ctx, mb.ID)
	if mb.SentFolder != "[Gmail]/Sent Mail" {
		t.Fatalf("sent folder %q", mb.SentFolder)
	}
	d, _ = svc.GetTicket(ctx, tk.ID, false)
	if d.Ticket.MessageCount != 4 || d.Messages[len(d.Messages)-1].Direction != "out" {
		t.Fatalf("gmail-sent reply not attached: %+v", d.Ticket)
	}
	if all, _ := svc.ListTickets(ctx, ListFilter{View: "all"}); len(all.Items) != 2 {
		t.Fatalf("unrelated sent mail created a ticket: %d tickets", len(all.Items))
	}

	// Notes stay internal.
	if _, err := svc.AddNote(ctx, tk.ID, "Prep system design"); err != nil {
		t.Fatal(err)
	}
	if len(outbox) != 1 {
		t.Fatal("note must not send mail")
	}

	// Snooze validation and wake-up.
	snoozed := "snoozed"
	if _, err := svc.UpdateTicket(ctx, tk.ID, TicketPatch{Status: &snoozed}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("snooze without time: %v", err)
	}
	until := clock.Add(2 * time.Hour)
	if tt, err := svc.UpdateTicket(ctx, tk.ID, TicketPatch{Status: &snoozed, SnoozedUntil: &until}); err != nil || tt.Status != "snoozed" {
		t.Fatalf("snooze: %+v %v", tt, err)
	}
	if n, _ := svc.WakeSnoozed(ctx); n != 0 {
		t.Fatal("woke too early")
	}
	clock = clock.Add(3 * time.Hour)
	if n, _ := svc.WakeSnoozed(ctx); n != 1 {
		t.Fatal("snooze did not end")
	}

	// Follow-up: no reply within 2 days reopens the ticket; a reply cancels it.
	if _, err := svc.Reply(ctx, tk.ID, ReplyInput{Body: "Any update?", FollowUpDays: 2}); err != nil {
		t.Fatal(err)
	}
	if d, _ := svc.GetTicket(ctx, tk.ID, false); d.Ticket.Status != "pending" || d.Ticket.FollowUpAt == nil {
		t.Fatalf("follow-up not set: %+v", d.Ticket)
	}
	clock = clock.Add(24 * time.Hour)
	if n, _ := svc.DueFollowUps(ctx); n != 0 {
		t.Fatal("follow-up fired early")
	}
	clock = clock.Add(25 * time.Hour)
	if n, _ := svc.DueFollowUps(ctx); n != 1 {
		t.Fatal("follow-up did not fire")
	}
	if d, _ := svc.GetTicket(ctx, tk.ID, false); d.Ticket.Status != "open" || d.Ticket.FollowUpAt != nil {
		t.Fatalf("after follow-up: %+v", d.Ticket)
	}
	if _, err := svc.Reply(ctx, tk.ID, ReplyInput{Body: "x", FollowUpDays: 91}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("follow-up bound: %v", err)
	}

	// Wrong password is reported on the mailbox, not swallowed.
	bad := "wrongwrongwrong1"
	mb, err = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Password: &bad})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SyncMailbox(ctx, mb); err == nil {
		t.Fatal("bad password should fail")
	}
	mb, _ = svc.Mailbox(ctx, mb.ID)
	if mb.LastError == "" {
		t.Fatal("last_error not recorded")
	}
}
