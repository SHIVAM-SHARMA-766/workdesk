package helpdesk

import (
	"context"
	"crypto/rand"
	"slices"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Match "any" joins the chosen filters with OR; the view, the search text
// and Automated mail still apply to every ticket.
func TestFilterMatchAny(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_match")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: time.Now}
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	mk := func(subject, status, priority string, unread, automated bool, created time.Time) int64 {
		var id int64
		if err := pool.QueryRow(ctx, `INSERT INTO tickets (mailbox_id, subject, requester_email, status, priority, unread, automated, created_at, last_message_at)
			VALUES ($1,$2,'c@x.io',$3,$4,$5,$6,$7,$7) RETURNING id`, mb.ID, subject, status, priority, unread, automated, created).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	now := time.Now()
	urgent := mk("printer urgent", "open", "urgent", false, false, now.Add(-90*24*time.Hour))
	unread := mk("printer unread", "open", "normal", true, false, now.Add(-90*24*time.Hour))
	both := mk("printer both", "open", "urgent", true, false, now.Add(-90*24*time.Hour))
	recent := mk("printer recent", "open", "low", false, false, now.Add(-time.Hour))
	neither := mk("printer old", "open", "normal", false, false, now.Add(-90*24*time.Hour))
	auto := mk("printer alert", "open", "urgent", true, true, now)
	resolved := mk("printer done", "resolved", "urgent", true, false, now)

	ids := func(f ListFilter) []int64 {
		t.Helper()
		f.View = "inbox"
		r, err := svc.ListTickets(ctx, f)
		if err != nil {
			t.Fatal(err)
		}
		var out []int64
		for _, tk := range r.Items {
			out = append(out, tk.ID)
		}
		slices.Sort(out)
		n, err := svc.CountTickets(ctx, f)
		if err != nil || n != len(out) {
			t.Fatalf("count %d vs list %d (%v)", n, len(out), err)
		}
		return out
	}
	want := func(got []int64, w ...int64) {
		t.Helper()
		slices.Sort(w)
		if !slices.Equal(got, w) {
			t.Fatalf("got %v, want %v", got, w)
		}
	}
	day := now.Add(-24 * time.Hour)
	f := ListFilter{Priorities: []string{"urgent"}, Unread: true, Auto: "hide"}
	want(ids(f), both)
	f.Match = "any"
	// Not the automated alert (Automated mail: hide), not the resolved one
	// (the Inbox view), whatever else matches.
	want(ids(f), urgent, unread, both)
	// A date range is one filter, both ends together.
	f.CreatedGTE = &day
	want(ids(f), urgent, unread, both, recent)
	f.Match = ""
	want(ids(f))
	// The search text narrows every match.
	f = ListFilter{Priorities: []string{"urgent"}, Unread: true, Match: "any", Query: "both"}
	want(ids(f), both)
	// One filter alone: the same either way.
	want(ids(ListFilter{Priorities: []string{"urgent"}, Match: "any"}), urgent, both, auto)
	_ = neither
	_ = resolved
}
