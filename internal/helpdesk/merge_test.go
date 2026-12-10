package helpdesk

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestMerge(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_merge")
	svc := &Service{DB: pool}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc) VALUES ('support@acme.io', 'support@acme.io', 'Support', '\x00') RETURNING id`)
	sup := one(`INSERT INTO ticket_projects (key, name) VALUES ('SUP', 'Support') RETURNING id`)
	ops := one(`INSERT INTO ticket_projects (key, name) VALUES ('OPS', 'Ops') RETURNING id`)
	base := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	ticket := func(subject, req string, project int64, unread bool) int64 {
		return one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, project_id, unread, status, last_message_at)
			VALUES ($1, $2, $3, '', $4, $5, 'open', $6) RETURNING id`, mb, subject, req, project, unread, base)
	}
	msg := func(tid int64, dir string, at time.Time) {
		exec(`INSERT INTO messages (ticket_id, mailbox_id, direction, text_body, sent_at) VALUES ($1, $2, $3, 'hi', $4)`, tid, mb, dir, at)
	}
	a := ticket("Printer broken", "ravi@cust.io", sup, false)
	b := ticket("Printer still broken", "RAVI@cust.io", sup, true)
	c := ticket("Same printer", "meena@cust.io", sup, false)
	foreign := ticket("Elsewhere", "x@cust.io", ops, false)
	msg(a, "in", base)
	msg(a, "out", base.Add(time.Hour))
	msg(b, "in", base.Add(2*time.Hour))
	msg(c, "in", base.Add(3*time.Hour))
	msg(c, "note", base.Add(4*time.Hour))
	exec(`UPDATE tickets SET message_count = 1, cc_emails = '{boss@cust.io}' WHERE id = $1`, c)
	tag := one(`INSERT INTO tags (name) VALUES ('hardware') RETURNING id`)
	exec(`INSERT INTO entity_tags (tag_id, entity_type, entity_id) VALUES ($1, 'ticket', $2)`, tag, b)
	exec(`INSERT INTO time_entries (entity_type, entity_id, started_at, ended_at) VALUES ('ticket', $1, $2, $3)`, c, base, base.Add(time.Minute))
	exec(`INSERT INTO links (src_type, src_id, dst_type, dst_id) VALUES ('issue', 7, 'ticket', $1), ('issue', 7, 'ticket', $2), ('ticket', $1, 'ticket', $2)`, a, b)
	exec(`INSERT INTO customer_notices (ticket_id, event) VALUES ($1, 'resolved')`, b)

	// Scope: someone limited to SUP cannot pull an OPS ticket in.
	supOnly := access.With(ctx, &access.Scope{Limits: map[string][]int64{access.Tickets: {sup}}})
	if _, err := svc.Merge(supOnly, a, MergeInput{IDs: []int64{foreign}}); err == nil {
		t.Fatal("merged a ticket outside scope")
	}
	if _, err := svc.Merge(ctx, a, MergeInput{IDs: []int64{a}}); err == nil {
		t.Fatal("merged a ticket into itself")
	}

	res, err := svc.Merge(supOnly, a, MergeInput{IDs: []int64{b, c, b}, AddCc: true})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(res.Merged, []int64{b, c}) || res.Messages != 3 {
		t.Fatalf("result %+v", res)
	}
	// Ravi is the primary's requester (case aside); Meena and her Cc join.
	if !slices.Equal(res.CcAdded, []string{"meena@cust.io", "boss@cust.io"}) || !slices.Equal(res.Ticket.CcEmails, res.CcAdded) {
		t.Fatalf("cc %v / %v", res.CcAdded, res.Ticket.CcEmails)
	}
	p := res.Ticket
	if p.MessageCount != 4 || !p.Unread || !p.LastMessageAt.Equal(base.Add(4*time.Hour)) || len(p.Tags) != 1 || p.MergedIntoID != nil {
		t.Fatalf("primary %+v", p)
	}
	var n int64
	pool.QueryRow(ctx, `SELECT count(*) FROM time_entries WHERE entity_type='ticket' AND entity_id=$1`, a).Scan(&n)
	if n != 1 {
		t.Fatalf("time entries %d", n)
	}
	// The issue link stays once; the link between the merged tickets goes.
	pool.QueryRow(ctx, `SELECT count(*) FROM links WHERE (src_type='ticket' AND src_id = ANY($1)) OR (dst_type='ticket' AND dst_id = ANY($1))`, []int64{a, b, c}).Scan(&n)
	if n != 1 {
		t.Fatalf("links %d", n)
	}
	var state string
	pool.QueryRow(ctx, `SELECT state FROM customer_notices WHERE ticket_id=$1`, b).Scan(&state)
	if state != "skipped" {
		t.Fatalf("notice %s", state)
	}
	for _, id := range []int64{b, c} {
		mt, err := scanTicket(pool.QueryRow(ctx, ticketSelect+` WHERE t.id=$1`, id))
		if err != nil {
			t.Fatal(err)
		}
		if mt.Status != "closed" || mt.MergedIntoID == nil || *mt.MergedIntoID != a || mt.MessageCount != 0 || mt.Unread {
			t.Fatalf("merged ticket %+v", mt)
		}
	}
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='ticket' AND ((entity_id=$1 AND action='merged') OR (entity_id = ANY($2) AND action='merged_into'))`, a, []int64{b, c}).Scan(&n)
	if n != 3 {
		t.Fatalf("activity %d", n)
	}

	// Merged tickets refuse work and further merges, but take read/unread.
	var em *ErrMerged
	if _, err := svc.AddNote(ctx, b, "late note"); !errors.As(err, &em) || em.Into != a {
		t.Fatalf("note on merged: %v", err)
	}
	if _, err := svc.Reply(ctx, b, ReplyInput{Body: "hello"}); !errors.As(err, &em) {
		t.Fatalf("reply on merged: %v", err)
	}
	open := "open"
	if _, err := svc.UpdateTicket(ctx, b, TicketPatch{Status: &open}); !errors.As(err, &em) {
		t.Fatalf("reopen merged: %v", err)
	}
	yes := true
	if _, err := svc.UpdateTicket(ctx, b, TicketPatch{Unread: &yes}); err != nil {
		t.Fatalf("unread on merged: %v", err)
	}
	if _, err := svc.Merge(ctx, b, MergeInput{IDs: []int64{foreign}}); !errors.As(err, &em) {
		t.Fatalf("merge into merged: %v", err)
	}
	if _, err := svc.Merge(ctx, foreign, MergeInput{IDs: []int64{c}}); err == nil {
		t.Fatal("merged an already merged ticket")
	}
	// Bulk skips merged tickets instead of failing the batch.
	r, err := svc.BulkUpdate(ctx, BulkInput{IDs: []int64{b, foreign}, Patch: TicketPatch{Status: &open}})
	if err != nil || r.Updated != 1 {
		t.Fatalf("bulk %+v %v", r, err)
	}

	// Cc list edits.
	if _, err := svc.SetCc(ctx, a, []string{"not an email"}); err == nil {
		t.Fatal("accepted a bad address")
	}
	got, err := svc.SetCc(ctx, a, []string{" Meena@cust.io ", "meena@cust.io"})
	if err != nil || !slices.Equal(got.CcEmails, []string{"meena@cust.io"}) {
		t.Fatalf("set cc %v %v", got, err)
	}
	if _, err := svc.SetCc(ctx, b, nil); !errors.As(err, &em) {
		t.Fatalf("cc on merged: %v", err)
	}
}
