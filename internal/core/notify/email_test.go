package notify

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

type fakeMail struct {
	sent []string
	fail error
}

func (f *fakeMail) SendSystem(_ context.Context, to, subject, body string) error {
	if f.fail != nil {
		return f.fail
	}
	f.sent = append(f.sent, to+"|"+subject+"|"+body)
	return nil
}

func TestEmailer(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "notify_email")
	id := func(email string, on bool, status string) int64 {
		var n int64
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, notify_email, status) VALUES ($1,'x',$2,$3,$4) RETURNING id`,
			email, strings.Split(email, "@")[0], on, status).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	boss, on, off, gone := id("boss@x.io", true, "active"), id("asha@x.io", true, "active"), id("ravi@x.io", false, "active"), id("old@x.io", true, "deactivated")
	for _, u := range []int64{on, off, gone} {
		if err := Send(ctx, pool, u, boss, "ticket_assigned", "#7 Printer down", "A ticket was assigned to you.", "/tickets/7"); err != nil {
			t.Fatal(err)
		}
	}
	// Your own action never notifies you.
	if err := Send(ctx, pool, boss, boss, "ticket_assigned", "#8", "x", "/tickets/8"); err != nil {
		t.Fatal(err)
	}
	var n int
	pool.QueryRow(ctx, `SELECT count(*) FROM notifications WHERE user_id=$1`, boss).Scan(&n)
	if n != 0 {
		t.Fatalf("self-notification stored")
	}

	m := &fakeMail{}
	e := &Emailer{DB: pool, Mail: m, PublicURL: "https://desk.example", OrgName: func(context.Context) string { return "Acme" }}
	sent, err := e.Deliver(ctx)
	if err != nil || sent != 1 || len(m.sent) != 1 {
		t.Fatalf("deliver: %d %v %v", sent, err, m.sent)
	}
	parts := strings.SplitN(m.sent[0], "|", 3)
	if parts[0] != "asha@x.io" || parts[1] != "[Acme] #7 Printer down" || !strings.Contains(parts[2], "https://desk.example/tickets/7") ||
		!strings.Contains(parts[2], "by boss") || !strings.Contains(parts[2], "/settings/profile") {
		t.Fatalf("mail: %q", m.sent[0])
	}
	state := func(u int64) (s string, attempts int) {
		pool.QueryRow(ctx, `SELECT email_state, email_attempts FROM notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 1`, u).Scan(&s, &attempts)
		return
	}
	if s, _ := state(on); s != "sent" {
		t.Fatalf("on: %s", s)
	}
	if s, _ := state(off); s != "skipped" {
		t.Fatalf("turned off: %s", s)
	}
	if s, _ := state(gone); s != "skipped" {
		t.Fatalf("deactivated: %s", s)
	}
	// Nothing is sent twice.
	if sent, _ := e.Deliver(ctx); sent != 0 || len(m.sent) != 1 {
		t.Fatalf("resent: %d", sent)
	}

	// SMTP down: retried on later passes, then given up.
	Send(ctx, pool, on, boss, "issue_assigned", "AC-1 Fix", "A task was assigned to you.", "/boards/1?issue=1")
	m.fail = errors.New("smtp down")
	for i := 0; i < maxAttempts; i++ {
		e.Deliver(ctx)
	}
	if s, a := state(on); s != "failed" || a != maxAttempts {
		t.Fatalf("after retries: %s %d", s, a)
	}
	m.fail = nil
	if sent, _ := e.Deliver(ctx); sent != 0 {
		t.Fatal("failed mail was sent again")
	}
}
