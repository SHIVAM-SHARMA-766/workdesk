package helpdesk

import (
	"context"
	"crypto/rand"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestSignatureFor(t *testing.T) {
	asha := &sender{name: "Asha Rao", signature: "Asha Rao\nBilling lead"}
	for _, c := range []struct {
		name string
		mb   *Mailbox
		who  *sender
		want string
	}{
		{"own above mailbox", &Mailbox{Signature: "Acme Support", AgentSignatures: true}, asha, "Asha Rao\nBilling lead\n\nAcme Support"},
		{"placed by mailbox", &Mailbox{Signature: "Thanks,\n{{agent.signature}}\n\nAcme Support", AgentSignatures: true}, asha, "Thanks,\nAsha Rao\nBilling lead\n\nAcme Support"},
		{"name only", &Mailbox{Signature: "{{agent.name}}\nAcme Support", AgentSignatures: true}, &sender{name: "Asha Rao"}, "Asha Rao\nAcme Support"},
		{"own turned off", &Mailbox{Signature: "{{agent.name}}\n{{agent.signature}}\nAcme Support", AgentSignatures: false}, asha, "Asha Rao\nAcme Support"},
		{"automatic mail", &Mailbox{Signature: "Thanks,\n{{agent.name}}\n{{agent.signature}}\n\nAcme Support", AgentSignatures: true}, nil, "Thanks,\n\nAcme Support"},
		{"no mailbox signature", &Mailbox{AgentSignatures: true}, asha, "Asha Rao\nBilling lead"},
		{"nothing", &Mailbox{AgentSignatures: true}, nil, ""},
		{"preview without mailbox", nil, asha, "Asha Rao\nBilling lead"},
	} {
		if got := signatureFor(c.mb, c.who); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestAgentSignatureOnReplies(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_signature")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock },
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { return nil }}
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", Password: &pw, Signature: "Acme Support"})
	if err != nil {
		t.Fatal(err)
	}
	if !mb.AgentSignatures {
		t.Fatal("a new mailbox should add personal signatures")
	}
	var asha int64
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules, signature)
		VALUES ('asha@acme.io','x','Asha Rao','agent','{tickets}','Asha Rao · Billing') RETURNING id`).Scan(&asha); err != nil {
		t.Fatal(err)
	}
	actx := access.WithUser(ctx, asha)
	res, err := svc.Ingest(ctx, mb, 1, crlf(fmt.Sprintf("From: Ravi <ravi@customer.io>\nTo: support@acme.io\nSubject: Refund\nMessage-ID: <s1@customer.io>\nDate: %s\n\nWhere is it?\n", clock.Format(time.RFC1123Z))), IngestOptions{})
	if err != nil {
		t.Fatal(err)
	}
	m, err := svc.Reply(actx, res.TicketID, ReplyInput{Body: "On its way."})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(m.Text, "-- \nAsha Rao · Billing\n\nAcme Support") || !strings.Contains(m.HTML, "Asha Rao · Billing") {
		t.Fatalf("reply text %q", m.Text)
	}

	// The mailbox turns personal signatures off, keeping its own; a PATCH
	// that leaves the setting out keeps it.
	off := false
	if mb, err = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Email: mb.Email, Signature: "{{agent.name}}\nAcme Support", AgentSignatures: &off}); err != nil {
		t.Fatal(err)
	}
	if mb, err = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Email: mb.Email, Signature: mb.Signature}); err != nil || mb.AgentSignatures {
		t.Fatalf("setting lost: %v %v", mb.AgentSignatures, err)
	}
	if m, err = svc.Reply(actx, res.TicketID, ReplyInput{Body: "Sent today."}); err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(m.Text, "-- \nAsha Rao\nAcme Support") || strings.Contains(m.Text, "Billing") {
		t.Fatalf("reply with personal signatures off: %q", m.Text)
	}

	// Mail sent with nobody signed in drops the sender lines.
	sig, err := svc.SignaturePreview(ctx, mb, nil)
	if err != nil || sig != "Acme Support" {
		t.Fatalf("automatic signature %q %v", sig, err)
	}
	// A preview of an unsaved signature uses it instead of the saved one.
	on := true
	mb, _ = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Email: mb.Email, Signature: "Acme Support", AgentSignatures: &on})
	draft := "Asha\nNew title"
	if sig, _ = svc.SignaturePreview(actx, mb, &draft); sig != "Asha\nNew title\n\nAcme Support" {
		t.Fatalf("preview %q", sig)
	}

	long := strings.Repeat("x", maxSignature+1)
	if _, err := svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Email: mb.Email, Signature: long}); err == nil {
		t.Fatal("accepted a 2,001-character mailbox signature")
	}
}
