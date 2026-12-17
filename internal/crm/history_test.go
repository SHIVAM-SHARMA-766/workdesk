package crm

import (
	"context"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestHistory(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "crm_history")
	svc := &Service{DB: pool, Mail: &helpdesk.Service{DB: pool}}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	sup := one(`INSERT INTO ticket_projects (key, name) VALUES ('SUP', 'Support') RETURNING id`)
	ops := one(`INSERT INTO ticket_projects (key, name) VALUES ('OPS', 'Ops') RETURNING id`)
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc, project_id) VALUES ('help@acme.io', 'help@acme.io', 'Help', '\x00', $1) RETURNING id`, sup)
	ticket := func(project int64, subject string) int64 {
		return one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id) VALUES ($1, $2, 'priya@initech.io', 'Priya', 'open', $3) RETURNING id`, mb, subject, project)
	}
	base := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	msg := func(tk int64, dir string, at time.Time, body string) int64 {
		from, to := "Priya@Initech.io", `[{"name":"Help","email":"help@acme.io"}]`
		if dir == "out" {
			from, to = "help@acme.io", `[{"name":"Priya","email":"priya@initech.io"}]`
		}
		return one(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, to_addrs, subject, text_body, sent_at)
			VALUES ($1, $2, $3, $4, $5::jsonb, 'Re: printer', $6, $7) RETURNING id`, tk, mb, dir, from, to, body, at)
	}
	a, b := ticket(sup, "Printer jams"), ticket(ops, "Invoice")
	msg(a, "in", base, "It jams on page two")
	msg(a, "out", base.Add(time.Hour), "Try the rear tray\n-- \nAcme Support")
	msg(b, "in", base.Add(2*time.Hour), "Invoice is wrong")
	same := base.Add(3 * time.Hour)
	msg(b, "out", same, "Fixed the invoice")
	other := one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id) VALUES ($1, 'Other', 'z@other.io', '', 'open', $2) RETURNING id`, mb, sup)
	pool.Exec(ctx, `UPDATE messages SET from_email='z@other.io' WHERE id=$1`, msg(other, "in", base, "not hers"))
	trashed := ticket(sup, "Gone")
	msg(trashed, "in", base.Add(4*time.Hour), "in trash")
	pool.Exec(ctx, `UPDATE tickets SET deleted_at=now() WHERE id=$1`, trashed)

	co, err := svc.SaveCompany(ctx, 0, CompanyInput{Name: sp("Initech")})
	if err != nil {
		t.Fatal(err)
	}
	c, err := svc.SaveContact(ctx, 0, ContactInput{Name: sp("Priya"), Emails: &[]string{"priya@initech.io"}, CompanyID: &co.ID})
	if err != nil {
		t.Fatal(err)
	}
	log := func(contact, company *int64, kind, body string, at time.Time) {
		if _, err := svc.AddInteraction(ctx, InteractionInput{ContactID: contact, CompanyID: company, Kind: kind, Body: body, At: &at}); err != nil {
			t.Fatal(err)
		}
	}
	log(&c.ID, nil, "call", "Called about the invoice", same) // same instant as an email
	log(&c.ID, nil, "note", "Prefers email", base.Add(-time.Hour))
	log(nil, &co.ID, "meeting", "Quarterly review", base.Add(5*time.Hour))

	// Page through two at a time: every entry once, newest first.
	var all []HistoryItem
	cur := ""
	for i := 0; i < 10; i++ {
		h, err := svc.ContactHistory(ctx, c.ID, HistoryQuery{Before: cur, Limit: 2})
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 && (h.Mail.Received != 2 || h.Mail.Sent != 2 || h.Mail.Tickets != 2 || h.Logged != 2 || !h.Mail.First.Equal(base)) {
			t.Fatalf("summary %+v logged %d", h.Mail, h.Logged)
		}
		all = append(all, h.Items...)
		if cur = h.Next; cur == "" {
			break
		}
	}
	var kinds []string
	for i, it := range all {
		kinds = append(kinds, it.Kind)
		if i > 0 && newer(it.key(), all[i-1].key()) {
			t.Fatalf("out of order at %d", i)
		}
	}
	if got := join(kinds); got != "email_out,call,email_in,email_out,email_in,note" {
		t.Fatalf("history %s", got)
	}
	if m := all[3].Mail; m == nil || m.TicketSubject != "Printer jams" || m.Snippet != "Try the rear tray" || m.Mailbox != "help@acme.io" || len(m.To) != 1 {
		t.Fatalf("email item %+v", all[3].Mail)
	}

	// Filters.
	only := func(q HistoryQuery) string {
		t.Helper()
		h, err := svc.ContactHistory(ctx, c.ID, q)
		if err != nil {
			t.Fatal(err)
		}
		var k []string
		for _, it := range h.Items {
			k = append(k, it.Kind)
		}
		return join(k)
	}
	if g := only(HistoryQuery{Type: "in"}); g != "email_in,email_in" {
		t.Fatalf("in: %s", g)
	}
	if g := only(HistoryQuery{Type: "log"}); g != "call,note" {
		t.Fatalf("log: %s", g)
	}
	if g := only(HistoryQuery{Query: "invoice"}); g != "email_out,call,email_in" {
		t.Fatalf("search: %s", g)
	}
	if _, err := svc.ContactHistory(ctx, c.ID, HistoryQuery{Type: "fax"}); err == nil {
		t.Fatal("bad type accepted")
	}
	if _, err := svc.ContactHistory(ctx, c.ID, HistoryQuery{Before: "!!"}); err == nil {
		t.Fatal("bad cursor accepted")
	}

	// Scope: an agent limited to Support sees only its emails; without the
	// Tickets module no emails at all, but logged entries stay.
	limited := access.With(ctx, &access.Scope{Limits: map[string][]int64{access.Tickets: {sup}}})
	h, _ := svc.ContactHistory(limited, c.ID, HistoryQuery{Type: "email"})
	if len(h.Items) != 2 || h.Mail.Received != 1 || h.Mail.Tickets != 1 {
		t.Fatalf("scoped: %d items, %+v", len(h.Items), h.Mail)
	}
	noTickets := access.With(ctx, &access.Scope{Modules: []string{"contacts"}})
	if g := only2(t, svc, noTickets, c.ID); g != "call,note" {
		t.Fatalf("no tickets module: %s", g)
	}

	// Company: its people's emails, their entries and its own.
	ch, err := svc.CompanyHistory(ctx, co.ID, HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(ch.Items) != 7 || ch.Items[0].Kind != "meeting" || ch.Logged != 3 {
		t.Fatalf("company: %d items, logged %d, %v", len(ch.Items), ch.Logged, err)
	}
}

func only2(t *testing.T, svc *Service, ctx context.Context, id int64) string {
	t.Helper()
	h, err := svc.ContactHistory(ctx, id, HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	var k []string
	for _, it := range h.Items {
		k = append(k, it.Kind)
	}
	return join(k)
}

func join(s []string) string {
	out := ""
	for i, x := range s {
		if i > 0 {
			out += ","
		}
		out += x
	}
	return out
}
