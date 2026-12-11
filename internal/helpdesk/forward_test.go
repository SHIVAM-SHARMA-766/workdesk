package helpdesk

import (
	"context"
	"crypto/rand"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestForwardAndBcc(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_forward")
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
	mb, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", DisplayName: "Acme Support", Password: &pw})
	ingest := func(uid int64, raw string) *IngestResult {
		t.Helper()
		res, err := svc.Ingest(ctx, mb, uid, crlf(raw), IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	res := ingest(1, fmt.Sprintf("From: Ravi Kumar <ravi@customer.io>\nTo: support@acme.io\nSubject: Printer jams\nMessage-ID: <in1@customer.io>\nDate: %s\n\nIt jams on page 2.\n", clock.Format(time.RFC1123Z)))
	tk := res.TicketID
	// Give the customer's mail an attachment to send along.
	sha, n, err := svc.Files.Put(ctx, pool, strings.NewReader("PDFDATA"), 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO attachments (message_id, file_sha256, filename, content_type, size) VALUES ($1, $2, 'jam.pdf', 'application/pdf', $3)`, res.MessageID, sha, n); err != nil {
		t.Fatal(err)
	}
	note, err := svc.AddNote(ctx, tk, "internal")
	if err != nil {
		t.Fatal(err)
	}

	// Forwarding: not a note, at least one address.
	if _, err := svc.Forward(ctx, tk, ForwardInput{MessageID: note.ID, To: []string{"vendor@printco.io"}}); err == nil {
		t.Fatal("forwarded a note")
	}
	if _, err := svc.Forward(ctx, tk, ForwardInput{}); err == nil {
		t.Fatal("forward without an address")
	}
	fw, err := svc.Forward(ctx, tk, ForwardInput{To: []string{"Print Co <vendor@printco.io>"}, Bcc: []string{"boss@acme.io"},
		Body: "Can you check this unit?", IncludeAttachments: true})
	if err != nil {
		t.Fatal(err)
	}
	m := last()
	raw := string(m.raw)
	if !slices.Equal(m.rcpts, []string{"vendor@printco.io", "boss@acme.io"}) || strings.Contains(raw, "boss@acme.io") {
		t.Fatalf("envelope %v / bcc in headers: %v", m.rcpts, strings.Contains(raw, "boss@acme.io"))
	}
	for _, want := range []string{"Subject: Fwd: Printer jams", "Can you check this unit?", "---------- Forwarded message ---------",
		"From: Ravi Kumar <ravi@customer.io>", "It jams on page 2.", `filename=jam.pdf`} {
		if !strings.Contains(raw, want) {
			t.Fatalf("forward lacks %q:\n%s", want, raw)
		}
	}
	if fw.Kind != "forward" || len(fw.Bcc) != 1 || len(fw.Attachments) != 1 {
		t.Fatalf("forward message %+v", fw)
	}
	// Not a reply: status, first response and last outbound stay.
	var status string
	var responded, lastOut *time.Time
	var count int
	pool.QueryRow(ctx, `SELECT status, first_responded_at, last_outbound_at, message_count FROM tickets WHERE id=$1`, tk).Scan(&status, &responded, &lastOut, &count)
	if status != "new" || responded != nil || lastOut != nil || count != 2 {
		t.Fatalf("after forward: %s %v %v %d", status, responded, lastOut, count)
	}

	// A reply with Bcc threads to the customer's mail, not the forward.
	if _, err := svc.Reply(ctx, tk, ReplyInput{Body: "Looking into it", Bcc: []string{"audit@acme.io"}}); err != nil {
		t.Fatal(err)
	}
	m = last()
	raw = string(m.raw)
	if !strings.Contains(raw, "In-Reply-To: <in1@customer.io>") || strings.Contains(raw, "audit@acme.io") || !slices.Contains(m.rcpts, "audit@acme.io") {
		t.Fatalf("reply: rcpts %v\n%s", m.rcpts, raw)
	}

	// The vendor answers the forward: in the ticket, unread, status kept.
	pool.Exec(ctx, `UPDATE tickets SET unread=false WHERE id=$1`, tk)
	var fwdID string
	pool.QueryRow(ctx, `SELECT message_id FROM messages WHERE id=$1`, fw.ID).Scan(&fwdID)
	ans := ingest(2, fmt.Sprintf("From: Print Co <vendor@printco.io>\nTo: support@acme.io\nSubject: Re: Fwd: Printer jams\nMessage-ID: <v1@printco.io>\nIn-Reply-To: <%s>\nReferences: <%s>\nDate: %s\n\nReplace the roller.\n",
		fwdID, fwdID, clock.Add(time.Minute).Format(time.RFC1123Z)))
	if ans.TicketID != tk || ans.Created {
		t.Fatalf("answer went to %+v", ans)
	}
	var kind string
	var unread bool
	pool.QueryRow(ctx, `SELECT kind FROM messages WHERE id=$1`, ans.MessageID).Scan(&kind)
	pool.QueryRow(ctx, `SELECT status, unread FROM tickets WHERE id=$1`, tk).Scan(&status, &unread)
	if kind != "forward_reply" || status != "pending" || !unread {
		t.Fatalf("answer: kind %q status %s unread %v", kind, status, unread)
	}
	var acts int
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action IN ('forwarded','forward_replied')`, tk).Scan(&acts)
	if acts != 2 {
		t.Fatalf("activity %d", acts)
	}
	// The next reply still goes to the customer's thread.
	if _, err := svc.Reply(ctx, tk, ReplyInput{Body: "Fixed"}); err != nil {
		t.Fatal(err)
	}
	if m := last(); strings.Contains(string(m.raw), "In-Reply-To: <v1@printco.io>") || strings.Contains(string(m.raw), "In-Reply-To: <"+fwdID+">") ||
		!slices.Equal(m.rcpts, []string{"ravi@customer.io"}) {
		t.Fatalf("reply after answer: %v", m.rcpts)
	}
	// The customer writing in the forward's thread is still the customer.
	cust := ingest(3, fmt.Sprintf("From: ravi@customer.io\nTo: support@acme.io\nSubject: Re: Fwd\nMessage-ID: <in2@customer.io>\nIn-Reply-To: <v1@printco.io>\nDate: %s\n\nThanks\n", clock.Add(2*time.Minute).Format(time.RFC1123Z)))
	pool.QueryRow(ctx, `SELECT kind FROM messages WHERE id=$1`, cust.MessageID).Scan(&kind)
	pool.QueryRow(ctx, `SELECT status FROM tickets WHERE id=$1`, tk).Scan(&status)
	if kind != "" || status != "open" {
		t.Fatalf("customer in forward thread: %q %s", kind, status)
	}

	// Compose with Bcc.
	if _, err := svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, To: []string{"new@customer.io"}, Bcc: []string{"crm@acme.io"}, Subject: "Hello", Body: "Hi"}); err != nil {
		t.Fatal(err)
	}
	if m := last(); !slices.Contains(m.rcpts, "crm@acme.io") || strings.Contains(string(m.raw), "crm@acme.io") {
		t.Fatalf("compose bcc: %v", m.rcpts)
	}
}
