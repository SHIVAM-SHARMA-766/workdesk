package helpdesk

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestWatchers(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_watchers")
	svc := &Service{DB: pool}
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
	user := func(name, role string, scoped bool) int64 {
		id := one(`INSERT INTO users (email, password_hash, name, role, modules, scoped) VALUES ($1, 'x', $2, $3, '{tickets}', $4) RETURNING id`,
			strings.ToLower(name)+"@acme.io", name, role, map[bool][]string{true: {"tickets"}, false: {}}[scoped])
		if scoped {
			one(`INSERT INTO user_access (user_id, module, ref_id) VALUES ($1, 'tickets', $2) RETURNING user_id`, id, ops)
		}
		return id
	}
	asha := user("Asha", "agent", false)
	ben := user("Ben", "agent", false)
	vik := user("Vik", "viewer", false)
	opsOnly := user("Olga", "agent", true)
	tk := one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, project_id, status) VALUES ($1, 'VPN down', 'c@cust.io', 'Cara', $2, 'open') RETURNING id`, mb, sup)
	as := func(id int64) context.Context { return access.WithUser(ctx, id) }
	notes := func(uid int64) []string {
		t.Helper()
		rows, err := pool.Query(ctx, `SELECT body FROM notifications WHERE user_id=$1 AND kind='ticket_watch' ORDER BY id`, uid)
		if err != nil {
			t.Fatal(err)
		}
		out, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	// Watch yourself; a teammate adds a viewer (told about it); a person
	// outside the project cannot be added.
	if _, err := svc.Watch(as(asha), tk, asha); err != nil {
		t.Fatal(err)
	}
	ws, err := svc.Watch(as(asha), tk, vik)
	if err != nil || len(ws) != 2 || ws[1].AddedBy != "Asha" || ws[0].AddedBy != "" {
		t.Fatalf("watchers %+v %v", ws, err)
	}
	if got := notes(vik); len(got) != 1 || got[0] != "Added you as a watcher." {
		t.Fatalf("added note %v", got)
	}
	if _, err := svc.Watch(as(asha), tk, opsOnly); err == nil || !strings.Contains(err.Error(), "cannot see") {
		t.Fatalf("scoped watcher: %v", err)
	}
	if ws, _ := svc.Watch(as(asha), tk, asha); len(ws) != 2 {
		t.Fatal("watching twice added a row")
	}

	// Ben changes status and owner: both watchers hear, Asha not about being
	// assigned (she gets the assignment notice), Ben (the actor) not at all.
	pending := "pending"
	if _, err := svc.UpdateTicket(as(ben), tk, TicketPatch{Status: &pending, AssigneeID: &asha}); err != nil {
		t.Fatal(err)
	}
	if got := notes(vik); len(got) != 2 || got[1] != "Status: Open → Waiting on them. Assigned to Asha." {
		t.Fatalf("viewer heard %v", got)
	}
	if got := notes(asha); len(got) != 1 || got[0] != "Status: Open → Waiting on them." {
		t.Fatalf("owner-watcher heard %v", got)
	}
	// A note mentioning Vik: Vik hears via the mention, Asha via watching.
	if _, err := svc.AddNote(as(ben), tk, "Checked the logs, [[user:"+strconv.FormatInt(vik, 10)+"|Vik]] see this"); err != nil {
		t.Fatal(err)
	}
	if got := notes(vik); len(got) != 2 {
		t.Fatalf("mentioned watcher got a second note: %v", got)
	}
	if got := notes(asha); len(got) != 2 || !strings.HasPrefix(got[1], "Added a note: “Checked the logs") {
		t.Fatalf("note %v", got)
	}
	// Customer reply: the owner already hears of it; the viewer does.
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := notifyWatchers(ctx, tx, tk, []Event{{Type: "customer_replied"}, {Type: "status", From: "pending", To: "open"}}, "Cara"); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := notes(vik); len(got) != 3 || got[2] != "Cara replied. Status: Waiting on them → Open." {
		t.Fatalf("customer reply %v", got)
	}
	if got := notes(asha); len(got) != 3 || got[2] != "Status: Waiting on them → Open." {
		t.Fatalf("owner on customer reply %v", got)
	}

	// Unassigning reads as such.
	zero := int64(0)
	if _, err := svc.UpdateTicket(as(ben), tk, TicketPatch{AssigneeID: &zero}); err != nil {
		t.Fatal(err)
	}
	if got := notes(asha); len(got) != 4 || got[3] != "Nobody owns it now." {
		t.Fatalf("unassigned %v", got)
	}

	// The Watching view and its count follow the person.
	f := ListFilter{View: "watching"}
	page, err := svc.ListTickets(as(vik), f)
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("watching list %+v %v", page, err)
	}
	if page, _ := svc.ListTickets(as(ben), f); len(page.Items) != 0 {
		t.Fatal("ben sees a ticket he does not watch")
	}
	if c, _ := svc.Counts(as(vik)); c["watching"] != 1 {
		t.Fatalf("count %v", c)
	}
	// A status filter keeps the watcher rule.
	if page, _ := svc.ListTickets(as(ben), ListFilter{View: "watching", Statuses: []string{"open"}}); len(page.Items) != 0 {
		t.Fatal("status filter dropped the watcher rule")
	}

	// Unwatch, and merge moves watchers to the primary.
	if ws, err := svc.Unwatch(as(vik), tk, vik); err != nil || len(ws) != 1 {
		t.Fatalf("unwatch %+v %v", ws, err)
	}
	other := one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, project_id, status) VALUES ($1, 'VPN again', 'c@cust.io', 'Cara', $2, 'open') RETURNING id`, mb, sup)
	if _, err := svc.Watch(as(ben), other, ben); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Merge(as(asha), tk, MergeInput{IDs: []int64{other}}); err != nil {
		t.Fatal(err)
	}
	d, err := svc.GetTicket(ctx, tk, false)
	if err != nil || len(d.Watchers) != 2 {
		t.Fatalf("watchers after merge %+v %v", d.Watchers, err)
	}
	var em *ErrMerged
	if _, err := svc.Watch(as(ben), other, asha); !errors.As(err, &em) {
		t.Fatalf("watch merged: %v", err)
	}
}
