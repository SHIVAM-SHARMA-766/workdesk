package helpdesk

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/settings"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestSpamBlocking(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_spam")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	st := &settings.Store{DB: pool}
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock }, Settings: st,
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { return nil }}
	var created []int64
	svc.OnNewTicket = func(_ context.Context, id int64) { created = append(created, id) }
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", DisplayName: "Acme", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	var agent int64
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ('ann@acme.io', 'x') RETURNING id`).Scan(&agent)
	as := access.WithUser(ctx, agent)

	// What may be blocked.
	for raw, want := range map[string]string{
		"":                "Type an address",
		"not an address":  "is not an address",
		"gmail.com":       "would block everyone",
		"@outlook.com":    "would block everyone",
		"support@acme.io": "one of your own mailboxes",
		"acme.io":         "one of your own mailboxes",
		"x@-bad-.com":     "is not an email address",
		"spam..io":        "is not an address",
	} {
		if _, err := svc.Block(as, raw, ""); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("%q: %v", raw, err)
		}
	}
	addr, err := svc.Block(as, "Ravi <RAVI@Promo.io>", "sales pitches")
	if err != nil || addr.Pattern != "ravi@promo.io" || addr.Domain || addr.Note != "sales pitches" || addr.CreatedBy != "ann@acme.io" {
		t.Fatalf("address: %+v %v", addr, err)
	}
	dom, err := svc.Block(as, "*.spamco.net", "")
	if err != nil || dom.Pattern != "spamco.net" || !dom.Domain {
		t.Fatalf("domain: %+v %v", dom, err)
	}
	var he *httpx.Error
	if _, err := svc.Block(as, "@SPAMCO.net", ""); !errors.As(err, &he) || he.Status != 409 {
		t.Fatalf("twice: %v", err)
	}

	ingest := func(uid int64, from, subject string) Ticket {
		t.Helper()
		res, err := svc.Ingest(ctx, mb, uid, crlf(fmt.Sprintf("From: %s\nTo: support@acme.io\nSubject: %s\nMessage-ID: <m%d@x.io>\nDate: %s\n\nBody\n", from, subject, uid, clock.Format(time.RFC1123Z))), IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		d, _ := svc.GetTicket(ctx, res.TicketID, false)
		return d.Ticket
	}
	// Blocked: straight to spam, read, no acknowledgement, no contact.
	tk := ingest(1, "Ravi <ravi@promo.io>", "Buy now")
	if tk.Status != "spam" || tk.Unread {
		t.Fatalf("blocked address: %s unread=%v", tk.Status, tk.Unread)
	}
	sub := ingest(2, "bot@mail.spamco.net", "Win")
	if sub.Status != "spam" {
		t.Fatalf("subdomain of a blocked domain: %s", sub.Status)
	}
	var notices, rulesRun int
	pool.QueryRow(ctx, `SELECT count(*) FROM customer_notices WHERE ticket_id = ANY($1)`, []int64{tk.ID, sub.ID}).Scan(&notices)
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='created' AND data->>'blocked'='ravi@promo.io'`, tk.ID).Scan(&rulesRun)
	if notices != 0 || len(created) != 0 || rulesRun != 1 {
		t.Fatalf("notices %d, contacts %v, history %d", notices, created, rulesRun)
	}
	list, _ := svc.BlockedSenders(ctx, "")
	for _, b := range list {
		if b.Hits != 1 || b.LastHitAt == nil {
			t.Fatalf("hits %+v", b)
		}
	}
	if l, _ := svc.BlockedSenders(ctx, "pitch"); len(l) != 1 || l[0].ID != addr.ID {
		t.Fatalf("search %v", l)
	}
	// Not blocked: an ordinary ticket. A lookalike domain is not covered.
	ok := ingest(3, "amy@notspamco.net", "Help")
	if ok.Status != "new" || !ok.Unread || len(created) != 1 {
		t.Fatalf("ordinary mail: %s %v %v", ok.Status, ok.Unread, created)
	}

	// The banner's check.
	c, _ := svc.CheckSender(ctx, "bot@mail.spamco.net")
	if c.Block == nil || c.Block.ID != dom.ID || c.Domain != "mail.spamco.net" || c.Free || c.Own {
		t.Fatalf("check %+v", c)
	}
	if c, _ := svc.CheckSender(ctx, "someone@gmail.com"); !c.Free || c.Block != nil {
		t.Fatalf("free %+v", c)
	}
	if c, _ := svc.CheckSender(ctx, "boss@acme.io"); !c.Own {
		t.Fatalf("own %+v", c)
	}
	// The address beats its domain when both are blocked.
	both, _ := svc.Block(as, "bot@mail.spamco.net", "")
	if c, _ := svc.CheckSender(ctx, "bot@mail.spamco.net"); c.Block.ID != both.ID {
		t.Fatalf("address first: %+v", c.Block)
	}

	// Unblocked: mail comes through again.
	if err := svc.Unblock(as, addr.ID); err != nil {
		t.Fatal(err)
	}
	if err := svc.Unblock(as, addr.ID); !errors.Is(err, httpx.ErrNotFound) {
		t.Fatalf("unblock twice: %v", err)
	}
	if again := ingest(4, "ravi@promo.io", "Hello again"); again.Status == "spam" {
		t.Fatal("still blocked")
	}

	// Old spam goes to Trash once the setting is on.
	pool.Exec(ctx, `UPDATE tickets SET status_changed_at = $2 WHERE id=$1`, tk.ID, clock.Add(-10*24*time.Hour))
	if n, _ := svc.AutoTrashSpam(ctx); n != 0 {
		t.Fatal("trashed with the setting off")
	}
	if n, _ := svc.SpamDue(ctx, 7); n != 1 {
		t.Fatalf("due %d", n)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO app_settings (key, value) VALUES ('spam_delete_days', '7')`); err != nil {
		t.Fatal(err)
	}
	if n, err := svc.AutoTrashSpam(ctx); err != nil || n != 1 {
		t.Fatalf("auto trash %d %v", n, err)
	}
	var gone bool
	pool.QueryRow(ctx, `SELECT deleted_at IS NOT NULL FROM tickets WHERE id=$1`, tk.ID).Scan(&gone)
	if !gone {
		t.Fatal("old spam not in Trash")
	}
	var recent bool
	pool.QueryRow(ctx, `SELECT deleted_at IS NULL FROM tickets WHERE id=$1`, sub.ID).Scan(&recent)
	if !recent {
		t.Fatal("recent spam trashed")
	}
}
