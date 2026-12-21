package helpdesk

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Two mailboxes in one list: counts per mailbox, one email that reached both
// known as such, and one conversation once the two tickets are merged.
func TestUnifiedInbox(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_unified")
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &Service{DB: pool, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock }}
	box := func(name string) (*Mailbox, int64) {
		t.Helper()
		var id, project int64
		if err := pool.QueryRow(ctx, `INSERT INTO ticket_projects (key, name) VALUES (upper(left($1, 3)), $1) RETURNING id`, name).Scan(&project); err != nil {
			t.Fatal(err)
		}
		if err := pool.QueryRow(ctx, `INSERT INTO mailboxes (email, username, password_enc, project_id, created_at)
			VALUES ($1, $1, '\x00', $2, now() - interval '10 days') RETURNING id`, name+"@acme.io", project).Scan(&id); err != nil {
			t.Fatal(err)
		}
		mb, err := svc.Mailbox(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return mb, project
	}
	support, supProject := box("support")
	sales, _ := box("sales")
	uid := int64(0)
	mail := func(mb *Mailbox, from, id, refs string) *IngestResult {
		t.Helper()
		uid++
		clock = clock.Add(time.Minute)
		ref := ""
		if refs != "" {
			ref = "In-Reply-To: <" + refs + ">\r\nReferences: <" + refs + ">\r\n"
		}
		res, err := svc.Ingest(ctx, mb, uid, []byte(fmt.Sprintf("From: %s\r\nTo: support@acme.io\r\nCc: sales@acme.io\r\nSubject: Quote\r\nMessage-ID: <%s>\r\n%sDate: %s\r\n\r\nHello",
			from, id, ref, clock.Format(time.RFC1123Z))), IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	a := mail(support, "ravi@cust.io", "q1@cust.io", "").TicketID
	b := mail(sales, "ravi@cust.io", "q1@cust.io", "").TicketID
	mail(sales, "meena@cust.io", "m1@cust.io", "")
	mail(sales, "tara@cust.io", "t1@cust.io", "")

	totals := func(ctx context.Context, f ListFilter) map[int64]int {
		t.Helper()
		items, err := svc.MailboxCounts(ctx, f)
		if err != nil {
			t.Fatal(err)
		}
		out := map[int64]int{}
		for _, x := range items {
			out[x.MailboxID] = x.Total
			if x.Unread != x.Total {
				t.Fatalf("unread %+v", x)
			}
		}
		return out
	}
	// The mailbox already picked does not change what the others show.
	if c := totals(ctx, ListFilter{View: "inbox", MailboxIDs: []int64{support.ID}}); c[support.ID] != 1 || c[sales.ID] != 3 {
		t.Fatalf("counts %v", c)
	}
	if c := totals(ctx, ListFilter{View: "inbox", Query: "meena"}); c[support.ID] != 0 || c[sales.ID] != 1 {
		t.Fatalf("filtered counts %v", c)
	}
	supOnly := access.With(ctx, &access.Scope{Limits: map[string][]int64{access.Tickets: {supProject}}})
	if c := totals(supOnly, ListFilter{View: "inbox"}); len(c) != 1 || c[support.ID] != 1 {
		t.Fatalf("scoped counts %v", c)
	}
	if c, err := svc.Counts(ctx, sales.ID); err != nil || c["inbox"] != 3 || c["attention"] != 3 || c["mine"] != 0 {
		t.Fatalf("sales view counts %v %v", c, err)
	}

	copies := func(ctx context.Context, id int64) []TicketCopy {
		t.Helper()
		d, err := svc.GetTicket(ctx, id, false)
		if err != nil {
			t.Fatal(err)
		}
		return d.Copies
	}
	if c := copies(ctx, a); len(c) != 1 || c[0].TicketID != b || c[0].MailboxEmail != "sales@acme.io" {
		t.Fatalf("copies of a: %+v", c)
	}
	if c := copies(supOnly, a); len(c) != 0 {
		t.Fatalf("a copy in someone else's client shows: %+v", c)
	}
	list, err := svc.ListTickets(ctx, ListFilter{View: "inbox"})
	if err != nil || len(list.Items) != 4 {
		t.Fatalf("list %v %v", list, err)
	}
	for _, it := range list.Items {
		if want := it.ID == a || it.ID == b; (len(it.Copies) == 1) != want {
			t.Fatalf("row %d copies %+v", it.ID, it.Copies)
		}
	}
	// An id alone does not make a copy: the sender must match too.
	if _, err := pool.Exec(ctx, `UPDATE messages SET from_email='mallory@evil.io' WHERE ticket_id=$1`, b); err != nil {
		t.Fatal(err)
	}
	if c := copies(ctx, a); len(c) != 0 {
		t.Fatalf("copies by id alone: %+v", c)
	}
	if _, err := pool.Exec(ctx, `UPDATE messages SET from_email='ravi@cust.io' WHERE ticket_id=$1`, b); err != nil {
		t.Fatal(err)
	}

	// Merged: one email, shown once, naming the other mailbox.
	if _, err := svc.Merge(ctx, a, MergeInput{IDs: []int64{b}}); err != nil {
		t.Fatal(err)
	}
	thread := func(want int) *TicketDetail {
		t.Helper()
		d, err := svc.GetTicket(ctx, a, false)
		if err != nil || len(d.Messages) != want || d.Ticket.MessageCount != want || len(d.Copies) != 0 {
			t.Fatalf("want %d messages, got %d (count %d) copies %v err %v", want, len(d.Messages), d.Ticket.MessageCount, d.Copies, err)
		}
		return d
	}
	d := thread(1)
	if m := d.Messages[0]; len(m.AlsoIn) != 1 || m.AlsoIn[0] != "sales@acme.io" {
		t.Fatalf("also in %v", m.AlsoIn)
	}
	// Having seen the shown one is enough to reply.
	if err := svc.checkSeen(ctx, a, d.Messages[0].ID); err != nil {
		t.Fatalf("hidden copy counts as unseen: %v", err)
	}
	// A reply to everyone reaches both mailboxes and lands once.
	if r := mail(support, "ravi@cust.io", "q2@cust.io", "q1@cust.io"); r.TicketID != a || r.Duplicate {
		t.Fatalf("reply %+v", r)
	}
	if r := mail(sales, "ravi@cust.io", "q2@cust.io", "q1@cust.io"); !r.Duplicate {
		t.Fatalf("second copy %+v", r)
	}
	// The next one answers a mail sales@ dropped: still the same ticket.
	if r := mail(sales, "ravi@cust.io", "q3@cust.io", "q2@cust.io"); r.TicketID != a {
		t.Fatalf("follow-up went to %+v, want %d", r, a)
	}
	thread(3)
}
