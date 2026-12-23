package helpdesk

import (
	"context"
	"fmt"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Numbered pages: an offset jumps to any page in any sort, and every page
// carries the total so the page links can be drawn.
func TestListPages(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_pages")
	svc := &Service{DB: pool}
	var mb int64
	if err := pool.QueryRow(ctx, `INSERT INTO mailboxes (email, username, display_name, password_enc) VALUES ('support@acme.io', 'support@acme.io', 'Support', '\x00') RETURNING id`).Scan(&mb); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 7; i++ {
		if _, err := pool.Exec(ctx, `INSERT INTO tickets (mailbox_id, subject, requester_email, status, last_message_at)
			VALUES ($1, $2, 'x@cust.io', 'open', now() - make_interval(mins => $3))`, mb, fmt.Sprintf("T%d", i), i); err != nil {
			t.Fatal(err)
		}
	}
	page := func(sort string, offset int) (subjects []string, total int, next string) {
		t.Helper()
		res, err := svc.ListTickets(ctx, ListFilter{View: "all", Sort: sort, Limit: 3, Offset: offset})
		if err != nil {
			t.Fatal(err)
		}
		for _, x := range res.Items {
			subjects = append(subjects, x.Subject)
		}
		return subjects, res.Total, res.NextCursor
	}
	for _, sort := range []string{"", "priority"} {
		got, total, next := page(sort, 3)
		if fmt.Sprint(got) != "[T4 T5 T6]" || total != 7 || next == "" {
			t.Fatalf("sort %q page 2: %v total %d next %q", sort, got, total, next)
		}
		got, total, next = page(sort, 6)
		if fmt.Sprint(got) != "[T7]" || total != 7 || next != "" {
			t.Fatalf("sort %q last page: %v total %d next %q", sort, got, total, next)
		}
		got, total, _ = page(sort, 30)
		if len(got) != 0 || total != 7 {
			t.Fatalf("sort %q past the end: %v total %d", sort, got, total)
		}
	}
}
