package helpdesk

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestDueDate(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_due")
	now := time.Now().UTC().Truncate(time.Minute)
	svc := &Service{DB: pool, Now: func() time.Time { return now }}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc) VALUES ('support@acme.io', 'support@acme.io', 'Support', '\x00') RETURNING id`)
	agent := one(`INSERT INTO users (email, password_hash) VALUES ('ann@acme.io', 'x') RETURNING id`)
	ticket := func(subject, status string) int64 {
		return one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, last_message_at, assignee_id)
			VALUES ($1, $2, 'x@cust.io', '', $3, now(), $4) RETURNING id`, mb, subject, status, agent)
	}
	setDue := func(id int64, v any) error {
		raw, _ := json.Marshal(v)
		_, err := svc.UpdateTicket(ctx, id, TicketPatch{DueAt: raw})
		return err
	}
	list := func(f ListFilter) map[int64]Ticket {
		t.Helper()
		f.Limit = 50
		res, err := svc.ListTickets(ctx, f)
		if err != nil {
			t.Fatal(err)
		}
		out := map[int64]Ticket{}
		for _, x := range res.Items {
			out[x.ID] = x
		}
		return out
	}
	late, soon, waiting, none := ticket("Late", "open"), ticket("Soon", "open"), ticket("Waiting", "pending"), ticket("No date", "open")

	if err := setDue(late, now.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := setDue(soon, now.Add(30*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := setDue(waiting, now.Add(-2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := list(ListFilter{View: "all"})[late]; got.DueAt == nil || !got.DueAt.Equal(now.Add(-time.Hour)) {
		t.Fatalf("due_at: %+v", got.DueAt)
	}
	// Overdue: past its date, waiting on the customer included; not the others.
	od := list(ListFilter{View: "overdue"})
	if _, ok := od[late]; !ok || len(od) != 2 {
		t.Fatalf("overdue view: %v", od)
	}
	if _, ok := od[waiting]; !ok {
		t.Fatal("pending ticket past its date not overdue")
	}
	if got := list(ListFilter{View: "all", Due: "date_overdue"}); len(got) != 2 {
		t.Fatalf("date_overdue filter: %d", len(got))
	}
	if got := list(ListFilter{View: "all", Due: "none"}); len(got) != 1 || got[none].ID != none {
		t.Fatalf("none filter: %v", got)
	}
	// Due sort: the earliest first, no date last.
	res, _ := svc.ListTickets(ctx, ListFilter{View: "all", Sort: "due", Limit: 10})
	if res.Items[0].ID != waiting || res.Items[3].ID != none {
		t.Fatalf("due sort: %d…%d", res.Items[0].ID, res.Items[3].ID)
	}
	if n := one(`SELECT count(*) FROM activity WHERE entity_id=$1 AND action='updated' AND data ? 'due'`, late); n != 1 {
		t.Fatalf("history: %d", n)
	}

	// The agent hears once per date; a new date can alert again.
	if n, err := svc.DueAlerts(ctx); err != nil || n != 2 {
		t.Fatalf("alerts: %d %v", n, err)
	}
	if n, _ := svc.DueAlerts(ctx); n != 0 {
		t.Fatal("alerted twice")
	}
	if err := setDue(late, now.Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	if n, _ := svc.DueAlerts(ctx); n != 1 {
		t.Fatalf("new date did not alert: %d", n)
	}
	if n := one(`SELECT count(*) FROM notifications WHERE user_id=$1 AND kind='ticket_due'`, agent); n != 3 {
		t.Fatalf("notifications: %d", n)
	}

	// Clearing; the same value again changes nothing; garbage is refused.
	if err := setDue(late, nil); err != nil {
		t.Fatal(err)
	}
	if got := list(ListFilter{View: "all"})[late]; got.DueAt != nil {
		t.Fatal("not cleared")
	}
	before := one(`SELECT count(*) FROM activity WHERE entity_id=$1`, soon)
	setDue(soon, now.Add(30*24*time.Hour))
	if one(`SELECT count(*) FROM activity WHERE entity_id=$1`, soon) != before {
		t.Fatal("unchanged date recorded")
	}
	if err := setDue(soon, "friday"); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("garbage: %v", err)
	}
	// Not on a ticket in Trash.
	pool.Exec(ctx, `UPDATE tickets SET deleted_at = now() WHERE id=$1`, none)
	if err := setDue(none, now); !errors.Is(err, ErrTrashed) {
		t.Fatalf("trashed: %v", err)
	}
}
