package helpdesk

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/settings"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Archive: only closed work goes; it leaves every view and count but
// Archive, is read only there, comes back by hand or with new mail, and the
// workspace setting archives old closed tickets on its own.
func TestArchive(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_archive")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock }, Settings: &settings.Store{DB: pool}}
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", DisplayName: "Support", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	one := func(q string, args ...any) (id int64) {
		t.Helper()
		if err := pool.QueryRow(ctx, q, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	asha := one(`INSERT INTO users (email, password_hash, name, role, status, modules) VALUES ('asha@x.io','x','Asha','agent','active','{tickets}') RETURNING id`)
	as := access.WithUser(ctx, asha)
	ticket := func(subject, status string, closedDaysAgo int) int64 {
		return one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, status_changed_at, last_message_at)
			VALUES ($1, $2, 'ravi@customer.io', 'Ravi', $3, now() - make_interval(days => $4), now()) RETURNING id`, mb.ID, subject, status, closedDaysAgo)
	}
	inView := func(view string) map[int64]bool {
		t.Helper()
		res, err := svc.ListTickets(ctx, ListFilter{View: view, Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		out := map[int64]bool{}
		for _, x := range res.Items {
			out[x.ID] = true
		}
		return out
	}
	done, closed, open := ticket("Done", "resolved", 1), ticket("Closed", "closed", 2), ticket("Open", "open", 0)

	// Only resolved and closed tickets go; the rest are counted as skipped.
	res, err := svc.ArchiveTickets(as, []int64{done, closed, open})
	if err != nil || res.Changed != 2 || res.Skipped != 1 {
		t.Fatalf("archive: %+v %v", res, err)
	}
	if v := inView("all"); v[done] || v[closed] || !v[open] {
		t.Fatalf("all view: %v", v)
	}
	if v := inView("resolved"); v[done] || v[closed] {
		t.Fatalf("resolved view: %v", v)
	}
	if v := inView("archive"); !v[done] || !v[closed] || v[open] {
		t.Fatalf("archive view: %v", v)
	}
	counts, err := svc.Counts(ctx)
	if err != nil || counts["archive"] != 2 || counts["resolved"] != 0 {
		t.Fatalf("counts: %v %v", counts, err)
	}
	d, _ := svc.GetTicket(ctx, done, false)
	if d.Ticket.ArchivedAt == nil || d.Ticket.ArchivedBy != "Asha" {
		t.Fatalf("archived by: %+v", d.Ticket)
	}

	// Read only: changes refused, read/unread allowed, no merging.
	reopen, high, unread := "open", "high", true
	for name, p := range map[string]TicketPatch{"status": {Status: &reopen}, "priority": {Priority: &high}} {
		if _, err := svc.UpdateTicket(as, done, p); !errors.Is(err, ErrArchived) {
			t.Errorf("%s on archived: %v", name, err)
		}
	}
	if _, err := svc.UpdateTicket(as, done, TicketPatch{Unread: &unread}); err != nil {
		t.Fatalf("unread on archived: %v", err)
	}
	if _, err := svc.Merge(as, open, MergeInput{IDs: []int64{done}}); err == nil {
		t.Fatal("merged an archived ticket")
	}

	// Unarchive by hand: back where it was, as it was.
	if res, err := svc.UnarchiveTickets(as, []int64{closed, open}); err != nil || res.Changed != 1 || res.Skipped != 1 {
		t.Fatalf("unarchive: %+v %v", res, err)
	}
	if v := inView("resolved"); !v[closed] {
		t.Fatal("unarchived ticket not back in Resolved")
	}
	if n := one(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action IN ('archived','unarchived')`, closed); n != 2 {
		t.Fatalf("history: %d", n)
	}

	// The customer writes again: the ticket comes back and reopens.
	msgID := "orig-1@customer.io"
	pool.Exec(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, message_id, from_email, subject, text_body, sent_at)
		VALUES ($1, $2, 'in', $3, 'ravi@customer.io', 'Done', 'first', now() - interval '3 days')`, done, mb.ID, msgID)
	raw := []byte(fmt.Sprintf("From: Ravi <ravi@customer.io>\r\nTo: support@acme.io\r\nSubject: Re: Done\r\nMessage-ID: <again-1@customer.io>\r\nIn-Reply-To: <%s>\r\nReferences: <%s>\r\nDate: %s\r\n\r\nIt broke again\r\n",
		msgID, msgID, clock.Format(time.RFC1123Z)))
	r, err := svc.Ingest(ctx, mb, 1, raw, IngestOptions{})
	if err != nil || r.TicketID != done || r.Created {
		t.Fatalf("ingest: %+v %v", r, err)
	}
	d, _ = svc.GetTicket(ctx, done, false)
	if d.Ticket.ArchivedAt != nil || d.Ticket.Status != "open" {
		t.Fatalf("after mail: archived %v status %s", d.Ticket.ArchivedAt, d.Ticket.Status)
	}
	if n := one(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='unarchived' AND data->>'by_mail'='true'`, done); n != 1 {
		t.Fatalf("unarchived by mail: %d", n)
	}

	// Automatic: off by default; then tickets closed longer than the setting go.
	old, recent := ticket("Old", "closed", 100), ticket("Recent", "resolved", 10)
	if n, err := svc.AutoArchive(ctx); err != nil || n != 0 {
		t.Fatalf("auto-archive while off: %d %v", n, err)
	}
	if n, err := svc.ArchiveDue(ctx, 90); err != nil || n != 1 {
		t.Fatalf("due in 90 days: %d %v", n, err)
	}
	pool.Exec(ctx, `INSERT INTO app_settings (key, value) VALUES ('archive_after_days', '90')`)
	if n, err := svc.AutoArchive(ctx); err != nil || n != 1 {
		t.Fatalf("auto-archive: %d %v", n, err)
	}
	if v := inView("archive"); !v[old] || v[recent] {
		t.Fatalf("auto-archived: %v", v)
	}
	if n := one(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='archived' AND data->>'auto'='true'`, old); n != 1 {
		t.Fatalf("auto history: %d", n)
	}
	if d, _ := svc.GetTicket(ctx, old, false); d.Ticket.ArchivedBy != "" {
		t.Fatalf("auto-archived by %q", d.Ticket.ArchivedBy)
	}

	// Trash wins: a ticket deleted from the Archive is in Trash, not Archive.
	if _, err := svc.TrashTickets(as, []int64{old}); err != nil {
		t.Fatal(err)
	}
	if v := inView("archive"); v[old] {
		t.Fatal("trashed ticket still in Archive")
	}
	if v := inView("trash"); !v[old] {
		t.Fatal("archived ticket not in Trash after deleting")
	}
}
