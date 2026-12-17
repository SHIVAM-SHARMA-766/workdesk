package helpdesk

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestTrash(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_trash")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock }}
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", DisplayName: "Support", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	uid := int64(0)
	raw := func(msgID, subject, extra, attachment string) []byte {
		body := "hello\r\n"
		ctype := ""
		if attachment != "" {
			ctype = "Content-Type: multipart/mixed; boundary=\"B\"\r\n"
			body = "--B\r\nContent-Type: text/plain\r\n\r\nsee attached\r\n--B\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=\"log.txt\"\r\n\r\n" +
				attachment + "\r\n--B--\r\n"
		}
		return []byte(fmt.Sprintf("From: Ravi <ravi@customer.io>\r\nTo: support@acme.io\r\nSubject: %s\r\nMessage-ID: <%s>\r\nDate: %s\r\n%s%s\r\n%s",
			subject, msgID, clock.Format(time.RFC1123Z), extra, ctype, body))
	}
	ingest := func(r []byte) *IngestResult {
		t.Helper()
		uid++
		res, err := svc.Ingest(ctx, mb, uid, r, IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	a := ingest(raw("a1@customer.io", "Printer", "", "same bytes in two tickets")).TicketID
	b := ingest(raw("b1@customer.io", "Printer again", "", "same bytes in two tickets")).TicketID
	c := ingest(raw("c1@customer.io", "Billing", "", "")).TicketID
	var sum string
	if err := pool.QueryRow(ctx, `SELECT a.file_sha256 FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.ticket_id=$1`, a).Scan(&sum); err != nil {
		t.Fatal(err)
	}

	listed := func(view string) map[int64]Ticket {
		t.Helper()
		res, err := svc.ListTickets(ctx, ListFilter{View: view, Limit: 50})
		if err != nil {
			t.Fatal(err)
		}
		out := map[int64]Ticket{}
		for _, x := range res.Items {
			out[x.ID] = x
		}
		return out
	}

	// Moving to Trash: out of every view and count, into Trash.
	if n, err := svc.TrashTickets(ctx, []int64{a}); err != nil || n != 1 {
		t.Fatalf("trash: %d %v", n, err)
	}
	if n, _ := svc.TrashTickets(ctx, []int64{a}); n != 0 {
		t.Fatalf("trashing twice moved %d", n)
	}
	for _, v := range []string{"inbox", "all", "active", "unassigned"} {
		if _, ok := listed(v)[a]; ok {
			t.Fatalf("trashed ticket in %s", v)
		}
	}
	tr := listed("trash")
	if got, ok := tr[a]; !ok || len(tr) != 1 || got.DeletedAt == nil || got.PurgeAt == nil || !got.PurgeAt.Equal(got.DeletedAt.AddDate(0, 0, trashDays)) {
		t.Fatalf("trash view: %+v", tr)
	}
	counts, err := svc.Counts(ctx)
	if err != nil || counts["trash"] != 1 || counts["all"] != 2 || counts["inbox"] != 2 {
		t.Fatalf("counts: %v %v", counts, err)
	}
	if hits, err := svc.Search(ctx, "printer", 10); err != nil || len(hits) != 1 || hits[0].ID != b {
		t.Fatalf("search: %+v %v", hits, err)
	}

	// A ticket in Trash takes no work, only read/unread; bulk skips it.
	resolved := "resolved"
	if _, err := svc.UpdateTicket(ctx, a, TicketPatch{Status: &resolved}); !errors.Is(err, ErrTrashed) {
		t.Fatalf("update trashed: %v", err)
	}
	read := false
	if _, err := svc.UpdateTicket(ctx, a, TicketPatch{Unread: &read}); err != nil {
		t.Fatalf("mark read: %v", err)
	}
	if res, err := svc.BulkUpdate(ctx, BulkInput{IDs: []int64{a, c}, Patch: TicketPatch{Status: &resolved}}); err != nil || res.Updated != 1 {
		t.Fatalf("bulk: %+v %v", res, err)
	}
	scID := int64(0)
	if err := pool.QueryRow(ctx, `INSERT INTO scenarios (name, actions) VALUES ('Escalate', '[{"type":"set_priority","value":"urgent"}]') RETURNING id`).Scan(&scID); err != nil {
		t.Fatal(err)
	}
	if res, err := svc.BulkScenario(ctx, []int64{a}, scID); err != nil || res.Updated != 0 {
		t.Fatalf("scenario on a trashed ticket: %+v %v", res, err)
	}
	if _, err := svc.Merge(ctx, b, MergeInput{IDs: []int64{a}}); err == nil {
		t.Fatal("merged a ticket in Trash")
	}

	// A reply to it starts a new ticket rather than landing in Trash.
	reply := ingest(raw("a2@customer.io", "Re: Printer", "In-Reply-To: <a1@customer.io>\r\n", ""))
	if reply.TicketID == a || reply.TicketID == 0 {
		t.Fatalf("reply went to %d", reply.TicketID)
	}

	// Restore brings it back as it was; then back to Trash.
	if n, err := svc.RestoreTickets(ctx, []int64{a}); err != nil || n != 1 {
		t.Fatalf("restore: %d %v", n, err)
	}
	if _, ok := listed("inbox")[a]; !ok {
		t.Fatal("restored ticket not in inbox")
	}
	if _, err := svc.TrashTickets(ctx, []int64{a}); err != nil {
		t.Fatal(err)
	}

	// Someone limited to another client cannot touch it.
	other := int64(0)
	if err := pool.QueryRow(ctx, `INSERT INTO ticket_projects (key, name) VALUES ('OPS', 'Ops') RETURNING id`).Scan(&other); err != nil {
		t.Fatal(err)
	}
	opsOnly := access.With(ctx, &access.Scope{Limits: map[string][]int64{access.Tickets: {other}}})
	if n, _ := svc.RestoreTickets(opsOnly, []int64{a}); n != 0 {
		t.Fatal("out-of-scope restore")
	}
	if n, _ := svc.PurgeTickets(opsOnly, []int64{a}); n != 0 {
		t.Fatal("out-of-scope purge")
	}

	// Things that hang off the ticket.
	tag := int64(0)
	if err := pool.QueryRow(ctx, `INSERT INTO tags (name) VALUES ('printers') RETURNING id`).Scan(&tag); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO entity_tags (tag_id, entity_type, entity_id) VALUES ($1, 'ticket', $2), ($1, 'ticket', $3)`, tag, a, b)
	exec(`INSERT INTO links (src_type, src_id, dst_type, dst_id) VALUES ('issue', 7, 'ticket', $1), ('ticket', $1, 'ticket', $2)`, a, b)
	exec(`INSERT INTO time_entries (entity_type, entity_id, started_at, ended_at) VALUES ('ticket', $1, $2, $2)`, a, clock)
	user := int64(0)
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ('ann@acme.io', 'x') RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO notifications (user_id, kind, title, href) VALUES ($1, 'ticket_assigned', 'Printer', $2), ($1, 'x', 'Printer', $3), ($1, 'x', 'Other', $4)`,
		user, fmt.Sprintf("/tickets/%d", a), fmt.Sprintf("/tickets/%d?m=1", a), fmt.Sprintf("/tickets/%d", b))

	// Deleting for good: only tickets in Trash go (c is not).
	if n, err := svc.PurgeTickets(ctx, []int64{a, c}); err != nil || n != 1 {
		t.Fatalf("purge: %d %v", n, err)
	}
	if count(`SELECT count(*) FROM tickets WHERE id=$1`, a) != 0 || count(`SELECT count(*) FROM tickets WHERE id=$1`, c) != 1 {
		t.Fatal("wrong tickets deleted")
	}
	for what, n := range map[string]int{
		"messages":      count(`SELECT count(*) FROM messages WHERE ticket_id=$1`, a),
		"tags":          count(`SELECT count(*) FROM entity_tags WHERE entity_type='ticket' AND entity_id=$1`, a),
		"links":         count(`SELECT count(*) FROM links WHERE (src_type='ticket' AND src_id=$1) OR (dst_type='ticket' AND dst_id=$1)`, a),
		"time":          count(`SELECT count(*) FROM time_entries WHERE entity_type='ticket' AND entity_id=$1`, a),
		"notifications": count(`SELECT count(*) FROM notifications WHERE href LIKE $1`, fmt.Sprintf("/tickets/%d%%", a)),
		"history":       count(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action <> 'deleted_forever'`, a),
	} {
		if n != 0 {
			t.Fatalf("%s left: %d", what, n)
		}
	}
	if count(`SELECT count(*) FROM entity_tags WHERE entity_id=$1`, b) != 1 || count(`SELECT count(*) FROM notifications`) != 1 {
		t.Fatal("other ticket's tags or notifications went too")
	}
	if count(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='deleted_forever' AND data->>'name' = $2`, a, fmt.Sprintf("#%d", a)) != 1 {
		t.Fatal("no audit line")
	}
	// The same file is still on ticket b: kept.
	if f, err := svc.Files.Open(sum); err != nil || count(`SELECT count(*) FROM files WHERE sha256=$1`, sum) != 1 {
		t.Fatalf("shared file removed: %v", err)
	} else {
		f.Close()
	}
	// A resync of the mailbox does not bring it back.
	if res := ingest(raw("a1@customer.io", "Printer", "", "same bytes in two tickets")); !res.Duplicate {
		t.Fatalf("resync brought it back: %+v", res)
	}

	// Trash empties itself after 30 days; the file goes with its last ticket.
	if _, err := svc.TrashTickets(ctx, []int64{b}); err != nil {
		t.Fatal(err)
	}
	if n, _ := svc.PurgeExpired(ctx); n != 0 {
		t.Fatal("purged too early")
	}
	exec(`UPDATE tickets SET deleted_at = $2 WHERE id=$1`, b, clock.AddDate(0, 0, -trashDays-1))
	if n, err := svc.PurgeExpired(ctx); err != nil || n != 1 {
		t.Fatalf("expired: %d %v", n, err)
	}
	if _, err := svc.Files.Open(sum); err == nil || count(`SELECT count(*) FROM files WHERE sha256=$1`, sum) != 0 {
		t.Fatal("unused file kept")
	}

	// Empty trash takes the rest.
	if _, err := svc.TrashTickets(ctx, []int64{c, reply.TicketID}); err != nil {
		t.Fatal(err)
	}
	if n, err := svc.EmptyTrash(ctx); err != nil || n != 2 || count(`SELECT count(*) FROM tickets`) != 0 {
		t.Fatalf("empty: %d %v", n, err)
	}
}
