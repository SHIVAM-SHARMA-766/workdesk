package helpdesk

import (
	"context"
	"crypto/rand"
	"errors"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/settings"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestSendSystem(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_system_mail")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	var from []string
	var raws []string
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()},
		SMTP: func(_ context.Context, m *Mailbox, _, f string, rcpts []string, raw []byte) error {
			from = append(from, f)
			raws = append(raws, string(raw))
			return nil
		}}

	if err := svc.SendSystem(ctx, "a@example.com", "Hi", "Body"); !errors.Is(err, ErrNoSystemMailbox) {
		t.Fatalf("no mailbox: %v", err)
	}
	pw := "pw"
	first, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "support@example.com", Password: &pw})
	second, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "other@example.com", Password: &pw})

	// Default: the first mailbox.
	if err := svc.SendSystem(ctx, "a@example.com", "Invite", "Join us"); err != nil {
		t.Fatal(err)
	}
	if from[0] != first.Email || !strings.Contains(raws[0], "Subject: Invite") || !strings.Contains(raws[0], "Join us") {
		t.Fatalf("default sender: %s %s", from[0], raws[0])
	}
	// Chosen in Settings.
	if _, err := pool.Exec(ctx, `INSERT INTO app_settings (key, value) VALUES ('system_mailbox_id', $1)`, []byte(itoa(second.ID))); err != nil {
		t.Fatal(err)
	}
	_ = svc.SendSystem(ctx, "a@example.com", "Reset", "Link")
	if from[1] != second.Email {
		t.Fatalf("chosen sender: %s", from[1])
	}
	// Chosen mailbox removed: falls back to the first.
	if _, err := pool.Exec(ctx, `DELETE FROM mailboxes WHERE id=$1`, second.ID); err != nil {
		t.Fatal(err)
	}
	_ = svc.SendSystem(ctx, "a@example.com", "Reset", "Link")
	if from[2] != first.Email {
		t.Fatalf("fallback sender: %s", from[2])
	}
	if err := svc.SendSystem(ctx, "not an address", "x", "y"); err == nil {
		t.Fatal("bad recipient accepted")
	}

	// The sender name: the mailbox's own, then the company name, then the
	// name chosen for workspace mail.
	svc.Settings = &settings.Store{DB: pool}
	name := func(want string) {
		t.Helper()
		_ = svc.SendSystem(ctx, "a@example.com", "Invite", "Join us")
		raw := raws[len(raws)-1]
		if !strings.Contains(raw, "From: "+want) {
			t.Fatalf("From, want %q: %s", want, raw[:strings.Index(raw, "\r\n\r\n")])
		}
	}
	name("<support@example.com>")
	pool.Exec(ctx, `INSERT INTO app_settings (key, value) VALUES ('org_name', '"Acme"')`)
	name(`"Acme" <support@example.com>`)
	pool.Exec(ctx, `INSERT INTO app_settings (key, value) VALUES ('system_from_name', '"Acme Team"')`)
	name(`"Acme Team" <support@example.com>`)
}
