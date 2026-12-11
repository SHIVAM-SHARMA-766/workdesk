package helpdesk

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestCustomStatuses(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_statuses")
	svc := &Service{DB: pool}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	str := func(s string) *string { return &s }
	admin := one(`INSERT INTO users (email, password_hash, name, role, modules) VALUES ('asha@acme.io', 'x', 'Asha', 'admin', '{tickets}') RETURNING id`)
	as := access.WithUser(ctx, admin)
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc) VALUES ('support@acme.io', 'support@acme.io', 'Support', '\x00') RETURNING id`)
	tk := one(`INSERT INTO tickets (mailbox_id, subject, requester_email, status) VALUES ($1, 'VPN down', 'c@cust.io', 'open') RETURNING id`, mb)

	// Names are checked: not a built-in one, not twice, a behaviour is needed.
	for _, in := range []StatusInput{{Name: str("Open"), Base: str("open")}, {Name: str("x")}, {Name: str("  "), Base: str("open")},
		{Name: str("Odd"), Base: str("resolved")}, {Name: str("Odd"), Base: str("open"), SLA: str("never")}} {
		if _, err := svc.CreateStatus(as, in); err == nil {
			t.Fatalf("accepted %+v", in)
		}
	}
	prog, err := svc.CreateStatus(as, StatusInput{Name: str(" In   progress "), Base: str("open"), Color: str("#0ea5e9")})
	if err != nil || prog.Name != "In progress" || prog.SLA != "base" || prog.Position != 0 {
		t.Fatalf("create %+v %v", prog, err)
	}
	var he *httpx.Error
	if _, err := svc.CreateStatus(as, StatusInput{Name: str("in PROGRESS"), Base: str("pending")}); !errors.As(err, &he) || he.Status != 409 {
		t.Fatalf("duplicate: %v", err)
	}
	hold, _ := svc.CreateStatus(as, StatusInput{Name: str("On hold"), Base: str("open"), SLA: str("pause")})
	vendor, _ := svc.CreateStatus(as, StatusInput{Name: str("Waiting on vendor"), Base: str("pending"), SLA: str("run")})
	if hold.Position != 1 || vendor.Position != 0 {
		t.Fatalf("positions %d %d", hold.Position, vendor.Position)
	}
	key := func(s TicketStatus) *string { return str(statusKey("", &s.ID)) }

	// Picking a custom status: the built-in one follows, the ticket shows it,
	// the activity names it.
	got, err := svc.UpdateTicket(as, tk, TicketPatch{Status: key(prog)})
	if err != nil || got.Status != "open" || got.StatusID == nil || *got.StatusID != prog.ID || got.StatusName != "In progress" || got.StatusColor != "#0ea5e9" {
		t.Fatalf("set custom %+v %v", got, err)
	}
	var logged string
	pool.QueryRow(ctx, `SELECT data->>'status' FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='updated' ORDER BY id DESC LIMIT 1`, tk).Scan(&logged)
	if logged != "In progress" {
		t.Fatalf("activity %q", logged)
	}
	if _, err := svc.UpdateTicket(as, tk, TicketPatch{Status: str("s999999")}); err == nil {
		t.Fatal("unknown custom status accepted")
	}

	// Filters: the custom key finds it, plain Open does not.
	list := func(st ...string) int {
		t.Helper()
		res, err := svc.ListTickets(as, ListFilter{View: "all", Statuses: st})
		if err != nil {
			t.Fatal(err)
		}
		return len(res.Items)
	}
	if list(*key(prog)) != 1 || list("open") != 0 || list("open", *key(prog)) != 1 || list(*key(hold)) != 0 {
		t.Fatal("status filters")
	}
	inbox, _ := svc.ListTickets(as, ListFilter{View: "inbox"})
	if len(inbox.Items) != 1 {
		t.Fatal("an open-like custom status left the inbox")
	}

	// SLA: On hold pauses although it is open-like; Waiting on vendor runs
	// although it is pending-like; back to In progress resumes.
	paused := func() bool {
		var p bool
		pool.QueryRow(ctx, `SELECT sla_paused_at IS NOT NULL FROM tickets WHERE id=$1`, tk).Scan(&p)
		return p
	}
	svc.UpdateTicket(as, tk, TicketPatch{Status: key(hold)})
	if !paused() {
		t.Fatal("On hold did not pause")
	}
	svc.UpdateTicket(as, tk, TicketPatch{Status: key(prog)})
	if paused() {
		t.Fatal("In progress did not resume")
	}
	got, _ = svc.UpdateTicket(as, tk, TicketPatch{Status: key(vendor)})
	if got.Status != "pending" || paused() {
		t.Fatalf("vendor: %s paused=%v", got.Status, paused())
	}
	if got, _ := svc.UpdateTicket(as, tk, TicketPatch{Status: str("pending")}); got.StatusID != nil || !paused() {
		t.Fatal("plain Waiting on them should clear the custom status and pause")
	}

	// Any other status change (a customer reply reopening) leaves it.
	svc.UpdateTicket(as, tk, TicketPatch{Status: key(vendor)})
	if _, err := pool.Exec(ctx, `UPDATE tickets SET status='open' WHERE id=$1`, tk); err != nil {
		t.Fatal(err)
	}
	var sid *int64
	pool.QueryRow(ctx, `SELECT status_id FROM tickets WHERE id=$1`, tk).Scan(&sid)
	if sid != nil {
		t.Fatal("reopening kept the pending-like status")
	}

	// Rules see the key, can test it and set it.
	svc.UpdateTicket(as, tk, TicketPatch{Status: key(prog)})
	facts, err := loadTicketFacts(ctx, pool, `WHERE t.id=$1`, tk)
	if err != nil || len(facts) != 1 || facts[0].status != *key(prog) {
		t.Fatalf("facts %+v %v", facts, err)
	}
	if !(Condition{Field: "status", Op: "is", Value: *key(prog)}).matchTicket(&facts[0], time.Now()) ||
		(Condition{Field: "status", Op: "is", Value: "open"}).matchTicket(&facts[0], time.Now()) {
		t.Fatal("condition on a custom status")
	}
	if err := (&Rule{Name: "x", Trigger: "update", Events: []Event{{Type: "status"}}, Conditions: []Condition{{Field: "status", Op: "is", Value: *key(vendor)}},
		Actions: []Action{{Type: "set_status", Value: *key(hold)}}}).validate(); err != nil {
		t.Fatalf("rule with custom statuses: %v", err)
	}
	if w := statusWord(ctx, pool, *key(hold)); w != "On hold" {
		t.Fatalf("status word %q", w)
	}

	// A new behaviour moves its tickets along and keeps them in it.
	if _, err := svc.UpdateStatus(as, prog.ID, StatusInput{Base: str("pending")}); err != nil {
		t.Fatal(err)
	}
	var status string
	pool.QueryRow(ctx, `SELECT status, status_id FROM tickets WHERE id=$1`, tk).Scan(&status, &sid)
	if status != "pending" || sid == nil || *sid != prog.ID || !paused() {
		t.Fatalf("behaviour change: %s %v paused=%v", status, sid, paused())
	}
	// Reorder within its kind; delete: tickets keep the built-in status.
	if err := svc.MoveStatus(as, prog.ID, -1); err != nil {
		t.Fatal(err)
	}
	all, _ := svc.Statuses(as)
	if len(all) != 3 || all[0].ID != prog.ID || all[0].Tickets != 1 || all[2].ID != hold.ID {
		t.Fatalf("order %+v", all)
	}
	n, err := svc.DeleteStatus(as, prog.ID)
	pool.QueryRow(ctx, `SELECT status, status_id FROM tickets WHERE id=$1`, tk).Scan(&status, &sid)
	if err != nil || n != 1 || status != "pending" || sid != nil {
		t.Fatalf("delete %d %v %s %v", n, err, status, sid)
	}
	var acts int
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='ticket_status'`).Scan(&acts)
	if acts != 5 { // three created, one updated, one deleted
		t.Fatalf("activity rows %d", acts)
	}
}
