package helpdesk

import (
	"context"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestRelatedTickets(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_related")
	svc := &Service{DB: pool}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	count := func(sql string, args ...any) int64 { return one(sql, args...) }
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc) VALUES ('support@acme.io', 'support@acme.io', 'Support', '\x00') RETURNING id`)
	sup := one(`INSERT INTO ticket_projects (key, name) VALUES ('SUP', 'Support') RETURNING id`)
	ops := one(`INSERT INTO ticket_projects (key, name) VALUES ('OPS', 'Ops') RETURNING id`)
	at := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	ticket := func(subject string, project int64) int64 {
		return one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, project_id, status, last_message_at)
			VALUES ($1, $2, 'x@cust.io', '', $3, 'open', $4) RETURNING id`, mb, subject, project, at)
	}
	a, b, c := ticket("Outage at site A", sup), ticket("Outage at site B", sup), ticket("Outage at site C", sup)
	foreign := ticket("Ops only", ops)
	ids := func(id int64) []int64 {
		t.Helper()
		items, err := svc.RelatedTickets(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		out := []int64{}
		for _, x := range items {
			out = append(out, x.ID)
		}
		return out
	}

	// Linking shows on both tickets, once, whichever side links again.
	if err := svc.LinkTickets(ctx, b, a); err != nil {
		t.Fatal(err)
	}
	if err := svc.LinkTickets(ctx, a, b); err != nil {
		t.Fatal(err)
	}
	if err := svc.LinkTickets(ctx, a, c); err != nil {
		t.Fatal(err)
	}
	if got := ids(a); len(got) != 2 || got[0] != c || got[1] != b {
		t.Fatalf("a related: %v", got)
	}
	if got := ids(b); len(got) != 1 || got[0] != a {
		t.Fatalf("b related: %v", got)
	}
	if n := count(`SELECT count(*) FROM links WHERE src_type='ticket' AND dst_type='ticket'`); n != 2 {
		t.Fatalf("links: %d", n)
	}
	if n := count(`SELECT count(*) FROM activity WHERE action='ticket_linked' AND entity_id = ANY($1)`, []int64{a, b, c}); n != 4 {
		t.Fatalf("history: %d", n)
	}

	// Refused: itself, a missing one, one in Trash, a merged one.
	if err := svc.LinkTickets(ctx, a, a); err == nil {
		t.Fatal("linked to itself")
	}
	if err := svc.LinkTickets(ctx, a, 999999); err == nil {
		t.Fatal("linked to a missing ticket")
	}
	gone := ticket("Deleted", sup)
	pool.Exec(ctx, `UPDATE tickets SET deleted_at = now() WHERE id=$1`, gone)
	if err := svc.LinkTickets(ctx, a, gone); err == nil {
		t.Fatal("linked to a ticket in Trash")
	}
	merged := ticket("Merged", sup)
	pool.Exec(ctx, `UPDATE tickets SET merged_into_id = $2 WHERE id=$1`, merged, b)
	if err := svc.LinkTickets(ctx, a, merged); err == nil {
		t.Fatal("linked to a merged ticket")
	}
	// A linked ticket moved to Trash drops out of the list.
	pool.Exec(ctx, `UPDATE tickets SET deleted_at = now() WHERE id=$1`, c)
	if got := ids(a); len(got) != 1 || got[0] != b {
		t.Fatalf("after trashing c: %v", got)
	}
	pool.Exec(ctx, `UPDATE tickets SET deleted_at = NULL WHERE id=$1`, c)

	// Someone limited to SUP cannot link to or see an OPS ticket.
	supOnly := access.With(ctx, &access.Scope{Limits: map[string][]int64{access.Tickets: {sup}}})
	if err := svc.LinkTickets(supOnly, a, foreign); err == nil {
		t.Fatal("linked out of scope")
	}
	if err := svc.LinkTickets(ctx, a, foreign); err != nil {
		t.Fatal(err)
	}
	if items, _ := svc.RelatedTickets(supOnly, a); len(items) != 2 {
		t.Fatalf("scoped list shows %d", len(items))
	}
	if err := svc.UnlinkTickets(supOnly, a, foreign); err == nil {
		t.Fatal("unlinked out of scope")
	}

	// Unlinking: from either side, recorded on both, then gone.
	if err := svc.UnlinkTickets(ctx, b, a); err != nil {
		t.Fatal(err)
	}
	if got := ids(b); len(got) != 0 {
		t.Fatalf("b after unlink: %v", got)
	}
	if n := count(`SELECT count(*) FROM activity WHERE action='ticket_unlinked' AND entity_id IN ($1, $2)`, a, b); n != 2 {
		t.Fatalf("unlink history: %d", n)
	}
	if err := svc.UnlinkTickets(ctx, b, a); err == nil {
		t.Fatal("unlinked twice")
	}
}
