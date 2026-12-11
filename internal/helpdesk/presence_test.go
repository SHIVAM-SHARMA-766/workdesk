package helpdesk

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestPresenceHub(t *testing.T) {
	var h presenceHub
	t0 := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	if got := h.beat(1, Present{UserID: 1, Name: "Asha", State: "viewing"}, t0); len(got) != 0 {
		t.Fatalf("alone: %+v", got)
	}
	h.beat(1, Present{UserID: 2, Name: "Ben", State: "viewing"}, t0.Add(time.Second))
	got := h.beat(1, Present{UserID: 3, Name: "Cara", State: "replying"}, t0.Add(2*time.Second))
	// Writers first, then who came first; never yourself.
	if len(got) != 2 || got[0].Name != "Asha" || got[1].Name != "Ben" {
		t.Fatalf("others: %+v", got)
	}
	got = h.beat(1, Present{UserID: 1, Name: "Asha", State: "viewing"}, t0.Add(3*time.Second))
	if len(got) != 2 || got[0].Name != "Cara" || got[0].State != "replying" {
		t.Fatalf("writer first: %+v", got)
	}
	// Since moves only when the state changes.
	h.beat(1, Present{UserID: 3, Name: "Cara", State: "replying"}, t0.Add(10*time.Second))
	if got := h.on([]int64{1}, 1, t0.Add(11*time.Second))[1]; got[0].Since != t0.Add(2*time.Second) {
		t.Fatalf("since moved: %+v", got[0])
	}
	// Leaving is at once; silence drops out after the TTL.
	h.leave(1, 2)
	if got := h.on([]int64{1, 2}, 1, t0.Add(12*time.Second)); len(got[1]) != 1 || len(got) != 1 {
		t.Fatalf("after leave: %+v", got)
	}
	if got := h.on([]int64{1}, 1, t0.Add(10*time.Second+PresenceTTL+time.Second)); len(got) != 0 {
		t.Fatalf("after ttl: %+v", got)
	}
	if len(h.m) != 0 {
		t.Fatalf("pruned map still holds %v", h.m)
	}
}

func TestPresenceAndSeen(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_presence")
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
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
	user := func(name, role string) int64 {
		return one(`INSERT INTO users (email, password_hash, name, role, modules) VALUES ($1, 'x', $2, $3, '{tickets}') RETURNING id`,
			strings.ToLower(name)+"@acme.io", name, role)
	}
	asha, ben, vik := user("Asha", "agent"), user("Ben", "agent"), user("Vik", "viewer")
	as := func(id int64) context.Context { return access.WithUser(ctx, id) }
	tk := one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status) VALUES ($1, 'VPN down', 'c@cust.io', 'Cara', 'open') RETURNING id`, mb)
	first := one(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, sent_at) VALUES ($1, $2, 'in', 'c@cust.io', 'Cara', now()) RETURNING id`, tk, mb)

	if _, err := svc.Beat(as(asha), tk, "typing"); err == nil {
		t.Fatal("unknown state accepted")
	}
	r, err := svc.Beat(as(asha), tk, "replying")
	if err != nil || len(r.Others) != 0 || r.LastMessageID != first {
		t.Fatalf("first beat %+v %v", r, err)
	}
	// A viewer is only ever viewing, and sees Asha replying.
	r, err = svc.Beat(as(vik), tk, "replying")
	if err != nil || len(r.Others) != 1 || r.Others[0].Name != "Asha" || r.Others[0].State != "replying" {
		t.Fatalf("viewer beat %+v %v", r, err)
	}
	r, _ = svc.Beat(as(ben), tk, "viewing")
	if len(r.Others) != 2 || r.Others[1].Name != "Vik" || r.Others[1].State != "viewing" {
		t.Fatalf("ben sees %+v", r.Others)
	}
	// The list shows the others on each row.
	res, err := svc.ListTickets(as(ben), ListFilter{View: "all"})
	if err != nil || len(res.Items) != 1 || len(res.Items[0].Present) != 2 {
		t.Fatalf("list presence %+v %v", res, err)
	}
	svc.Leave(as(asha), tk)
	res, _ = svc.ListTickets(as(ben), ListFilter{View: "all"})
	if len(res.Items[0].Present) != 1 || res.Items[0].Present[0].Name != "Vik" {
		t.Fatalf("after leave %+v", res.Items[0].Present)
	}
	if _, err := svc.Beat(as(ben), tk+999, "viewing"); err == nil {
		t.Fatal("beat on a missing ticket")
	}

	// Reply guard: Ben's note and Cara's mail after Asha started are news to
	// her; her own note and automatic notices are not.
	if err := svc.checkSeen(as(asha), tk, first); err != nil {
		t.Fatalf("nothing new: %v", err)
	}
	one(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, author_id, sent_at) VALUES ($1, $2, 'note', '', $3, now()) RETURNING id`, tk, mb, asha)
	one(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, kind, sent_at) VALUES ($1, $2, 'out', 'support@acme.io', 'notice', now()) RETURNING id`, tk, mb)
	if err := svc.checkSeen(as(asha), tk, first); err != nil {
		t.Fatalf("own note / notice counted: %v", err)
	}
	one(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, author_id, sent_at) VALUES ($1, $2, 'note', '', $3, now()) RETURNING id`, tk, mb, ben)
	last := one(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, sent_at) VALUES ($1, $2, 'in', 'c@cust.io', 'Cara', now()) RETURNING id`, tk, mb)
	_, err = svc.Reply(as(asha), tk, ReplyInput{Body: "On it", SeenMessageID: first})
	var changed *ErrTicketChanged
	if !errors.As(err, &changed) || len(changed.Newer) != 2 || changed.Newer[0].Who != "Ben" || changed.Newer[1].Who != "Cara" {
		t.Fatalf("reply guard %v %+v", err, changed)
	}
	if !strings.HasPrefix(err.Error(), "2 new messages arrived while you were writing; the latest: Cara wrote in") {
		t.Fatalf("message %q", err)
	}
	if err := svc.checkSeen(as(asha), tk, last); err != nil {
		t.Fatalf("seen the latest: %v", err)
	}
	if err := svc.checkSeen(as(asha), tk, 0); err != nil {
		t.Fatalf("0 skips: %v", err)
	}
}
