package helpdesk

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestMailboxAliases(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_aliases")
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
	last := func() sent {
		mu.Lock()
		defer mu.Unlock()
		return outbox[len(outbox)-1]
	}
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", DisplayName: "Acme Support", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	if mb.Aliases == nil || len(mb.Aliases) != 0 {
		t.Fatalf("new mailbox aliases %v", mb.Aliases)
	}
	var globex int64
	if err := pool.QueryRow(ctx, `INSERT INTO ticket_projects (name, key) VALUES ('Globex', 'GLX') RETURNING id`).Scan(&globex); err != nil {
		t.Fatal(err)
	}

	// Checks on the list.
	bad := [][]Alias{
		{{Email: "not-an-address"}},
		{{Email: "support@acme.io"}},
		{{Email: "a@acme.io"}, {Email: "A@acme.io"}},
		{{Email: "x@acme.io", ProjectID: ptr(int64(999999))}},
	}
	for _, list := range bad {
		if _, err := svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Aliases: &list}); err == nil {
			t.Fatalf("accepted %v", list)
		}
	}
	list := []Alias{
		{Email: " Help@Globex.io ", DisplayName: "Globex Help", ProjectID: &globex},
		{Email: "billing@acme.io"},
		{Email: ""}, // a blank row is dropped
	}
	mb, err = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Aliases: &list})
	if err != nil {
		t.Fatal(err)
	}
	if len(mb.Aliases) != 2 || mb.Aliases[0].Email != "billing@acme.io" || mb.Aliases[1].Email != "help@globex.io" ||
		mb.Aliases[1].DisplayName != "Globex Help" || mb.Aliases[1].ProjectID == nil || *mb.Aliases[1].ProjectID != globex {
		t.Fatalf("aliases %+v", mb.Aliases)
	}
	// A PATCH without aliases keeps them.
	if mb, err = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{DisplayName: "Acme Support"}); err != nil || len(mb.Aliases) != 2 {
		t.Fatalf("kept: %v %v", mb, err)
	}
	// Another mailbox cannot take an alias, nor use an alias as its address.
	other, err := svc.CreateMailbox(ctx, MailboxInput{Email: "sales@acme.io", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	taken := []Alias{{Email: "billing@acme.io"}}
	var he *httpx.Error
	if _, err := svc.UpdateMailbox(ctx, other.ID, MailboxInput{Aliases: &taken}); !errors.As(err, &he) || he.Status != 409 {
		t.Fatalf("taken alias: %v", err)
	}
	own := append([]Alias{{Email: "sales@acme.io"}}, list[:2]...)
	if _, err := svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Aliases: &own}); err == nil {
		t.Fatal("another mailbox's address taken as an alias")
	}
	if mb, _ = svc.Mailbox(ctx, mb.ID); len(mb.Aliases) != 2 {
		t.Fatalf("a failed save changed the aliases: %+v", mb.Aliases)
	}

	ingest := func(uid int64, raw string) *IngestResult {
		t.Helper()
		res, err := svc.Ingest(ctx, mb, uid, crlf(raw), IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	ticket := func(id int64) Ticket {
		t.Helper()
		d, err := svc.GetTicket(ctx, id, false)
		if err != nil {
			t.Fatal(err)
		}
		return d.Ticket
	}
	date := clock.Format(time.RFC1123Z)

	// Mail to the client's alias: that client, answered from the alias.
	res := ingest(1, fmt.Sprintf("From: Ravi <ravi@customer.io>\nTo: Globex Help <help@globex.io>\nSubject: Login broken\nMessage-ID: <a1@customer.io>\nDate: %s\n\nCannot log in.\n", date))
	tk := ticket(res.TicketID)
	if tk.ReplyFrom != "help@globex.io" || tk.ProjectID == nil || *tk.ProjectID != globex {
		t.Fatalf("alias ticket: reply_from %q project %v", tk.ReplyFrom, tk.ProjectID)
	}
	if _, err := svc.Reply(ctx, tk.ID, ReplyInput{Body: "Looking into it."}); err != nil {
		t.Fatal(err)
	}
	m := last()
	raw := string(m.raw)
	if !strings.Contains(raw, "From: \"Globex Help\" <help@globex.io>") || !strings.Contains(raw, "@globex.io>") || m.from != "support@acme.io" {
		t.Fatalf("reply from: envelope %q\n%.400s", m.from, raw)
	}
	d, _ := svc.GetTicket(ctx, tk.ID, false)
	if out := d.Messages[len(d.Messages)-1]; out.FromEmail != "help@globex.io" || out.FromName != "Globex Help" {
		t.Fatalf("stored from %q %q", out.FromEmail, out.FromName)
	}
	// Our own copy from Gmail's Sent folder is ours, not the customer's.
	res2 := ingest(2, fmt.Sprintf("From: Globex Help <help@globex.io>\nTo: newcust@customer.io\nSubject: Hello\nMessage-ID: <s1@globex.io>\nDate: %s\n\nHi.\n", date))
	if t2 := ticket(res2.TicketID); t2.Source != "outbound" || t2.RequesterEmail != "newcust@customer.io" || t2.ReplyFrom != "help@globex.io" {
		t.Fatalf("sent from alias: %+v", t2)
	}

	// An alias with no client of its own stays in the mailbox's client; Bcc
	// to an alias is found from the delivery headers.
	res = ingest(3, fmt.Sprintf("Delivered-To: support@acme.io\nX-Original-To: billing@acme.io\nFrom: amy@customer.io\nTo: someone@else.io\nSubject: Invoice\nMessage-ID: <b1@customer.io>\nDate: %s\n\nInvoice?\n", date))
	if tk := ticket(res.TicketID); tk.ReplyFrom != "billing@acme.io" || tk.ProjectID == nil || *tk.ProjectID != *mb.ProjectID {
		t.Fatalf("bcc alias: %q %v", tk.ReplyFrom, tk.ProjectID)
	}
	// Mail to the mailbox itself: no alias.
	res = ingest(4, fmt.Sprintf("From: bob@customer.io\nTo: support@acme.io\nSubject: Hi\nMessage-ID: <c1@customer.io>\nDate: %s\n\nHi\n", date))
	plain := res.TicketID
	if tk := ticket(plain); tk.ReplyFrom != "" {
		t.Fatalf("plain: %q", tk.ReplyFrom)
	}

	// Choosing the address on a ticket.
	if _, err := svc.UpdateTicket(ctx, plain, TicketPatch{ReplyFrom: ptr("nope@acme.io")}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("unknown address: %v", err)
	}
	if tk, err := svc.UpdateTicket(ctx, plain, TicketPatch{ReplyFrom: ptr("Billing@acme.io")}); err != nil || tk.ReplyFrom != "billing@acme.io" {
		t.Fatalf("set: %v %v", tk, err)
	}
	var changes string
	pool.QueryRow(ctx, `SELECT data::text FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='updated' ORDER BY id DESC LIMIT 1`, plain).Scan(&changes)
	if !strings.Contains(changes, "billing@acme.io") {
		t.Fatalf("activity %s", changes)
	}
	if _, err := svc.Reply(ctx, plain, ReplyInput{Body: "Sent."}); err != nil {
		t.Fatal(err)
	}
	if raw := string(last().raw); !strings.Contains(raw, "From: \"Acme Support\" <billing@acme.io>") {
		t.Fatalf("alias without a name takes the mailbox's: %.300s", raw)
	}
	// The mailbox's own address means "no alias".
	if tk, err := svc.UpdateTicket(ctx, plain, TicketPatch{ReplyFrom: ptr("support@acme.io")}); err != nil || tk.ReplyFrom != "" {
		t.Fatalf("back to mailbox: %v %v", tk, err)
	}

	// Forward and automatic emails go from the alias too.
	if _, err := svc.Forward(ctx, tk.ID, ForwardInput{To: []string{"vendor@printco.io"}, Body: "FYI"}); err != nil {
		t.Fatal(err)
	}
	if raw := string(last().raw); !strings.Contains(raw, "<help@globex.io>") {
		t.Fatalf("forward from: %.300s", raw)
	}
	// Acknowledgements queued so far went out on their own.
	if _, err := svc.SendNotices(ctx); err != nil {
		t.Fatal(err)
	}
	on := true
	if err := svc.UpdateNotice(ctx, "resolved", NoticeInput{Enabled: &on, Body: ptr("Closed by {{mailbox.name}} <{{mailbox.email}}>")}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateTicket(ctx, tk.ID, TicketPatch{Status: ptr("resolved")}); err != nil {
		t.Fatal(err)
	}
	if n, err := svc.SendNotices(ctx); err != nil || n != 1 {
		t.Fatalf("notices %d %v", n, err)
	}
	if raw := string(last().raw); !strings.Contains(raw, "From: \"Globex Help\" <help@globex.io>") || !strings.Contains(raw, "Closed by Globex Help <help@globex.io>") {
		t.Fatalf("notice: %.600s", raw)
	}

	// A new email can go from an alias, and lands in its client.
	id, err := svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, From: "help@globex.io", To: []string{"lead@prospect.io"}, Subject: "Welcome", Body: "Hello"})
	if err != nil {
		t.Fatal(err)
	}
	if tk := ticket(id); tk.ReplyFrom != "help@globex.io" || tk.ProjectID == nil || *tk.ProjectID != globex {
		t.Fatalf("compose: %q %v", tk.ReplyFrom, tk.ProjectID)
	}
	if raw := string(last().raw); !strings.Contains(raw, "<help@globex.io>") {
		t.Fatalf("compose from: %.300s", raw)
	}
	if _, err := svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, From: "sales@acme.io", To: []string{"x@y.io"}, Subject: "s", Body: "b"}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("compose from another mailbox: %v", err)
	}

	// Removing an alias: its tickets answer from the mailbox again.
	keep := []Alias{{Email: "billing@acme.io"}}
	if _, err := svc.UpdateMailbox(ctx, mb.ID, MailboxInput{DisplayName: "Acme Support", Aliases: &keep}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Reply(ctx, id, ReplyInput{Body: "Again"}); err != nil {
		t.Fatal(err)
	}
	if raw := string(last().raw); !strings.Contains(raw, "From: \"Acme Support\" <support@acme.io>") {
		t.Fatalf("removed alias: %.900s", raw)
	}
	// Deleting the mailbox deletes its aliases.
	if err := svc.DeleteMailbox(ctx, other.ID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT 1 FROM mailbox_aliases WHERE mailbox_id=$1`, other.ID).Scan(new(int)); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("aliases left: %v", err)
	}
}
