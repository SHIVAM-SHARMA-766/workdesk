package helpdesk

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// A ticket logged for a phone call: no mail goes out, the agent's notes are
// the first message, the SLA treats the call as answered, and the source can
// be filtered, exported and corrected.
func TestLoggedTicket(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_logged")
	now := time.Now().UTC().Truncate(time.Second)
	sent := 0
	svc := &Service{DB: pool, Now: func() time.Time { return now },
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { sent++; return nil }}
	one := func(q string, args ...any) (id int64) {
		t.Helper()
		if err := pool.QueryRow(ctx, q, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	sup := one(`INSERT INTO ticket_projects (key, name) VALUES ('SUP', 'Support') RETURNING id`)
	ops := one(`INSERT INTO ticket_projects (key, name) VALUES ('OPS', 'Ops') RETURNING id`)
	asha := one(`INSERT INTO users (email, password_hash, name, role, status, modules) VALUES ('asha@x.io','x','Asha','agent','active','{tickets}') RETURNING id`)
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc, project_id) VALUES ('support@x.io', 'support@x.io', 'Support', '\x00', $1) RETURNING id`, sup)
	as := access.WithUser(ctx, asha)

	id, err := svc.LogTicket(as, LogInput{MailboxID: mb, RequesterEmail: "Cara <cara@cust.io>", Source: "phone",
		Subject: " Printer jammed ", Body: "Called about the printer on floor 2.", Priority: "high", AssigneeID: asha})
	if err != nil {
		t.Fatal(err)
	}
	if sent != 0 {
		t.Fatalf("%d emails sent for a logged ticket", sent)
	}
	d, err := svc.GetTicket(ctx, id, false)
	if err != nil {
		t.Fatal(err)
	}
	k := d.Ticket
	if k.Source != "phone" || k.Status != "open" || k.Subject != "Printer jammed" || k.RequesterEmail != "cara@cust.io" ||
		k.RequesterName != "Cara" || k.Priority != "high" || k.AssigneeID == nil || *k.AssigneeID != asha || k.Unread || k.FirstResponse {
		t.Fatalf("ticket: %+v", k)
	}
	if len(d.Messages) != 1 {
		t.Fatalf("messages: %d", len(d.Messages))
	}
	if m := d.Messages[0]; m.Direction != "in" || m.Kind != "logged" || m.Text != "Called about the printer on floor 2." || m.FromEmail != "cara@cust.io" {
		t.Fatalf("message: %+v", m)
	}
	var started, responded *time.Time
	if err := pool.QueryRow(ctx, `SELECT res_started_at, first_responded_at FROM tickets WHERE id=$1`, id).Scan(&started, &responded); err != nil {
		t.Fatal(err)
	}
	if started == nil || responded == nil || !started.Equal(now) || !responded.Equal(now) {
		t.Fatalf("sla clocks: %v %v", started, responded)
	}
	if n := one(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='logged'`, id); n != 1 {
		t.Fatalf("logged activity: %d", n)
	}
	// Not an email: the contact's mail history leaves it out.
	if items, err := svc.MailHistory(ctx, []string{"cara@cust.io"}, MailQuery{Limit: 10}); err != nil || len(items) != 0 {
		t.Fatalf("mail history: %v %v", items, err)
	}

	// Sorted out on the call: logged straight as resolved.
	done, err := svc.LogTicket(as, LogInput{MailboxID: mb, RequesterEmail: "dev@cust.io", RequesterName: "Dev", Source: "in_person",
		Subject: "Password reset", Body: "Reset at the desk.", Resolved: true})
	if err != nil {
		t.Fatal(err)
	}
	if d, _ := svc.GetTicket(ctx, done, false); d.Ticket.Status != "resolved" || d.Ticket.Source != "in_person" || d.Ticket.RequesterName != "Dev" {
		t.Fatalf("resolved: %+v", d.Ticket)
	}

	// The customer is emailed only when asked: the acknowledgement, or the
	// "Ticket resolved" email when logged as resolved; never both.
	pool.Exec(ctx, `UPDATE notification_templates SET enabled = true`)
	notices := func(id int64) (out []string) {
		t.Helper()
		rows, err := pool.Query(ctx, `SELECT event FROM customer_notices WHERE ticket_id=$1 AND state='pending' ORDER BY event`, id)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var e string
			rows.Scan(&e)
			out = append(out, e)
		}
		return out
	}
	for name, c := range map[string]struct {
		in   LogInput
		want string
	}{
		"quiet":           {LogInput{Source: "phone"}, ""},
		"quiet resolved":  {LogInput{Source: "phone", Resolved: true}, ""},
		"notify":          {LogInput{Source: "chat", Notify: true}, "ack"},
		"notify resolved": {LogInput{Source: "other", Notify: true, Resolved: true}, "resolved"},
	} {
		in := c.in
		in.MailboxID, in.RequesterEmail, in.Subject, in.Body = mb, "n@cust.io", name, "x"
		nid, err := svc.LogTicket(as, in)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := strings.Join(notices(nid), ","); got != c.want {
			t.Errorf("%s: notices %q, want %q", name, got, c.want)
		}
	}
	// Ticket counts below include these.
	pool.Exec(ctx, `DELETE FROM tickets WHERE requester_email = 'n@cust.io'`)

	// Refused, and nothing kept.
	before := one(`SELECT count(*) FROM tickets`)
	scoped := access.With(as, &access.Scope{Limits: map[string][]int64{access.Tickets: {ops}}})
	for name, c := range map[string]struct {
		ctx context.Context
		in  LogInput
	}{
		"no subject":   {as, LogInput{MailboxID: mb, RequesterEmail: "a@b.io", Source: "phone", Body: "x"}},
		"email source": {as, LogInput{MailboxID: mb, RequesterEmail: "a@b.io", Source: "email", Subject: "s", Body: "x"}},
		"no email":     {as, LogInput{MailboxID: mb, RequesterEmail: "", Source: "phone", Subject: "s", Body: "x"}},
		"bad email":    {as, LogInput{MailboxID: mb, RequesterEmail: "not an address", Source: "phone", Subject: "s", Body: "x"}},
		"no body":      {as, LogInput{MailboxID: mb, RequesterEmail: "a@b.io", Source: "phone", Subject: "s", Body: "  "}},
		"bad priority": {as, LogInput{MailboxID: mb, RequesterEmail: "a@b.io", Source: "phone", Subject: "s", Body: "x", Priority: "meh"}},
		"other client": {scoped, LogInput{MailboxID: mb, RequesterEmail: "a@b.io", Source: "phone", Subject: "s", Body: "x"}},
	} {
		if _, err := svc.LogTicket(c.ctx, c.in); !errors.Is(err, ErrInvalidPatch) {
			t.Errorf("%s: %v", name, err)
		}
	}
	// A required field blocks resolving, and the whole ticket is rolled back.
	one(`INSERT INTO ticket_fields (label, kind, required_on_resolve) VALUES ('Area', 'text', true) RETURNING id`)
	if _, err := svc.LogTicket(as, LogInput{MailboxID: mb, RequesterEmail: "a@b.io", Source: "chat", Subject: "s", Body: "x", Resolved: true}); err == nil {
		t.Fatal("resolved despite a required field")
	}
	if after := one(`SELECT count(*) FROM tickets`); after != before {
		t.Fatalf("refused tickets kept: %d -> %d", before, after)
	}
	pool.Exec(ctx, `DELETE FROM ticket_fields`)

	// Mail-made tickets: email in, outbound when an agent wrote first.
	mail := one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status) VALUES ($1, 'Mail', 'e@cust.io', '', 'open') RETURNING id`, mb)

	// Filter, export and correct.
	ids := func(src ...string) map[int64]bool {
		t.Helper()
		res, err := svc.ListTickets(ctx, ListFilter{View: "all", Sources: src, Limit: 50})
		if err != nil {
			t.Fatal(err)
		}
		out := map[int64]bool{}
		for _, x := range res.Items {
			out[x.ID] = true
		}
		return out
	}
	if got := ids("phone"); len(got) != 1 || !got[id] {
		t.Fatalf("phone filter: %v", got)
	}
	if got := ids("email", "in_person", "nonsense"); len(got) != 2 || !got[mail] || !got[done] {
		t.Fatalf("email+in person filter: %v", got)
	}
	var csv bytes.Buffer
	if _, err := svc.ExportTickets(ctx, ListFilter{View: "all", Sources: []string{"phone"}}, time.UTC, &csv); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(csv.String(), ",Source,") || !strings.Contains(csv.String(), ",Phone,") {
		t.Fatalf("csv: %s", csv.String())
	}
	chat := "chat"
	if _, err := svc.UpdateTicket(as, mail, TicketPatch{Source: &chat}); err != nil {
		t.Fatal(err)
	}
	if n := one(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='updated' AND data->>'source'='chat'`, mail); n != 1 {
		t.Fatalf("source change history: %d", n)
	}
	bad := "fax"
	if _, err := svc.UpdateTicket(as, mail, TicketPatch{Source: &bad}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("bad source: %v", err)
	}
}
