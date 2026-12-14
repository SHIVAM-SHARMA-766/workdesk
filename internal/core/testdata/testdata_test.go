package testdata

import (
	"context"
	"crypto/rand"
	"fmt"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestCleanup(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "testdata")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	hd := &helpdesk.Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}}
	pw := "pw"
	mb, err := hd.CreateMailbox(ctx, helpdesk.MailboxInput{Email: "support@desk.example", DisplayName: "Support", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	uid := int64(0)
	mail := func(from, subject, msgID string) *helpdesk.IngestResult {
		t.Helper()
		uid++
		raw := fmt.Sprintf("From: %s\r\nTo: support@desk.example\r\nSubject: %s\r\nMessage-ID: <%s>\r\nDate: Mon, 14 Dec 2026 10:00:00 +0000\r\n\r\nhello\r\n", from, subject, msgID)
		res, err := hd.Ingest(ctx, mb, uid, []byte(raw), helpdesk.IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	// Real work, some of it close to the test names on purpose.
	// A customer's own "E2E ..." subject is real work.
	real := mail("ana@customer.io", "E2E encryption question", "real1@customer.io")
	keep := mail("ana@customer.io", "Printer jams", "real2@customer.io")
	exec(`INSERT INTO projects (key, name) VALUES ('JOB', 'Job hunt tips'), ('OPS', 'Ops')`)
	exec(`INSERT INTO drawings (title) VALUES ('Prod architecture'), ('Network')`)
	exec(`INSERT INTO companies (name) VALUES ('Acme Corp'), ('Acme')`)
	exec(`INSERT INTO users (email, password_hash, role) VALUES ('owner@example.invalid', 'x', 'owner'), ('dev@company.io', 'x', 'agent')`)

	// Test data.
	gone := mail("cust-fwd@example.invalid", "Forward me", "test1@example.invalid")
	// The workspace writing to itself, as the collision suite does.
	var e2eID int64
	if err := pool.QueryRow(ctx, `INSERT INTO tickets (mailbox_id, subject, requester_email) VALUES ($1, 'E2E collision', 'Support@desk.example') RETURNING id`, mb.ID).Scan(&e2eID); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, subject, text_body, message_id, sent_at)
		VALUES ($1, $2, 'out', 'support@desk.example', 'E2E collision', 'hi', 'test2@desk.example', now())`, e2eID, mb.ID)
	exec(`INSERT INTO projects (key, name) VALUES ('JH4', 'Job hunt 4170'), ('E2E', 'E2E board')`)
	exec(`INSERT INTO drawings (title) VALUES ('Prod architecture ab12'), ('hang test'), ('E2E thumbs x')`)
	exec(`INSERT INTO companies (name) VALUES ('Acme ab12'), ('E2E Co 1'), ('Acme cd34')`)
	exec(`INSERT INTO company_domains (domain, company_id) SELECT 'e2e-ff00.example', id FROM companies WHERE name='Acme Corp'`)
	exec(`INSERT INTO applications (company_id, role) SELECT id, 'DevOps' FROM companies WHERE name='Acme cd34'`)
	exec(`INSERT INTO users (email, password_hash, role) VALUES ('assign-agent@example.invalid', 'x', 'agent')`)
	exec(`INSERT INTO ticket_statuses (name, base) VALUES ('E2E status abc', 'open')`)

	found, err := Find(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]string{
		"tickets":         {fmt.Sprintf("#%d E2E collision", e2eID), fmt.Sprintf("#%d Forward me", gone.TicketID)},
		"boards":          {"JH4 Job hunt 4170", "E2E E2E board"},
		"drawings":        {"Prod architecture ab12", "hang test", "E2E thumbs x"},
		"companies":       {"Acme Corp", "Acme ab12", "E2E Co 1"}, // Acme Corp: by its e2e-*.example domain
		"ticket statuses": {"E2E status abc"},
		"people":          {"assign-agent@example.invalid"},
	}
	check := func(groups []Group) {
		t.Helper()
		got := map[string][]string{}
		for _, g := range groups {
			for _, it := range g.Items {
				got[g.Kind] = append(got[g.Kind], it.Label)
			}
		}
		if len(got) != len(want) {
			t.Fatalf("kinds: %v", got)
		}
		for k, w := range want {
			g := got[k]
			set := map[string]bool{}
			for _, x := range g {
				set[x] = true
			}
			if len(g) != len(w) {
				t.Fatalf("%s: %v, want %v", k, g, w)
			}
			for _, x := range w {
				if !set[x] {
					t.Fatalf("%s: %v, want %v", k, g, w)
				}
			}
		}
	}
	check(found)

	kept, err := Kept(ctx, pool)
	if err != nil || len(kept) != 1 || kept[0].Items[0].Label != "Acme cd34" {
		t.Fatalf("kept: %+v %v", kept, err)
	}

	// Nothing changed by Find.
	var n int
	pool.QueryRow(ctx, `SELECT count(*) FROM tickets`).Scan(&n)
	if n != 4 {
		t.Fatalf("find changed tickets: %d", n)
	}

	removed, err := Remove(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	check(removed)
	if again, _ := Find(ctx, pool); len(again) != 0 {
		t.Fatalf("left after remove: %+v", again)
	}
	pool.QueryRow(ctx, `SELECT count(*) FROM tickets WHERE id = ANY($1)`, []int64{real.TicketID, keep.TicketID}).Scan(&n)
	if n != 2 {
		t.Fatalf("real tickets removed: %d left", n)
	}
	for _, q := range []string{
		`SELECT count(*) FROM projects WHERE name IN ('Job hunt tips', 'Ops')`,
		`SELECT count(*) FROM drawings WHERE title IN ('Prod architecture', 'Network')`,
		`SELECT count(*) FROM companies WHERE name IN ('Acme', 'Acme cd34')`,
		`SELECT count(*) FROM users WHERE email IN ('owner@example.invalid', 'dev@company.io')`,
	} {
		if pool.QueryRow(ctx, q).Scan(&n); n != 2 {
			t.Fatalf("%s: %d", q, n)
		}
	}

	// The removed tickets' mail does not come back on a full resync.
	if r := mail("cust-fwd@example.invalid", "Forward me", "test1@example.invalid"); !r.Duplicate {
		t.Fatalf("removed mail came back: %+v", r)
	}
	if r := mail("ana@customer.io", "Re: E2E collision", "test2@desk.example"); !r.Duplicate {
		t.Fatalf("removed sent mail came back: %+v", r)
	}
	if r := mail("ana@customer.io", "Something new", "new@customer.io"); r.Duplicate || !r.Created {
		t.Fatalf("new mail: %+v", r)
	}
}
