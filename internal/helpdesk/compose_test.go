package helpdesk

import (
	"context"
	"crypto/rand"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// A new ticket is sent with its properties: bad ones are refused before any
// mail leaves, and one that goes bad during the send is not a failed send.
func TestComposeProperties(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_compose")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	sent := 0
	during := func() {}
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()},
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { sent++; during(); return nil }}
	one := func(q string, args ...any) (id int64) {
		t.Helper()
		if err := pool.QueryRow(ctx, q, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	sup := one(`INSERT INTO ticket_projects (key, name) VALUES ('SUP', 'Support') RETURNING id`)
	ops := one(`INSERT INTO ticket_projects (key, name) VALUES ('OPS', 'Ops') RETURNING id`)
	billing := one(`INSERT INTO ticket_groups (project_id, name) VALUES ($1, 'Billing') RETURNING id`, sup)
	night := one(`INSERT INTO ticket_groups (project_id, name) VALUES ($1, 'Night') RETURNING id`, ops)
	person := func(email, role, status, modules string) int64 {
		return one(`INSERT INTO users (email, password_hash, name, role, status, modules) VALUES ($1,'x',$1,$2,$3,$4) RETURNING id`, email, role, status, modules)
	}
	asha := person("asha@x.io", "agent", "active", "{tickets}")
	viewer := person("view@x.io", "viewer", "active", "{tickets}")
	gone := person("gone@x.io", "agent", "deactivated", "{tickets}")
	vip := one(`INSERT INTO tags (name) VALUES ('vip') RETURNING id`)
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@x.io", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	pool.Exec(ctx, `UPDATE mailboxes SET project_id=$2 WHERE id=$1`, mb.ID, sup)
	base := func() ComposeInput {
		return ComposeInput{MailboxID: mb.ID, To: []string{"c@x.io"}, Subject: "Hello", Body: "b"}
	}

	in := base()
	in.Priority, in.GroupID, in.AssigneeID, in.TagIDs = "high", &night, asha, []int64{vip}
	id, err := svc.Compose(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	d, err := svc.GetTicket(ctx, id, false)
	if err != nil {
		t.Fatal(err)
	}
	if k := d.Ticket; k.Priority != "high" || k.ProjectID == nil || *k.ProjectID != ops || k.GroupID == nil || *k.GroupID != night ||
		k.AssigneeID == nil || *k.AssigneeID != asha || len(k.Tags) != 1 || k.Status != "pending" {
		t.Fatalf("properties: %+v", k)
	}
	if n := one(`SELECT count(*) FROM notifications WHERE user_id=$1 AND kind='ticket_assigned'`, asha); n != 1 {
		t.Fatalf("assignee told %d times", n)
	}

	// Refused, and nothing sent.
	sent = 0
	missing := int64(999999)
	scoped := access.With(ctx, &access.Scope{Limits: map[string][]int64{access.Tickets: {sup}}})
	for name, c := range map[string]struct {
		ctx context.Context
		set func(*ComposeInput)
	}{
		"priority":            {ctx, func(i *ComposeInput) { i.Priority = "huge" }},
		"no such project":     {ctx, func(i *ComposeInput) { i.ProjectID = &missing }},
		"no such group":       {ctx, func(i *ComposeInput) { i.GroupID = &missing }},
		"group elsewhere":     {ctx, func(i *ComposeInput) { i.ProjectID, i.GroupID = &sup, &night }},
		"viewer":              {ctx, func(i *ComposeInput) { i.AssigneeID = viewer }},
		"deactivated":         {ctx, func(i *ComposeInput) { i.AssigneeID = gone }},
		"no such person":      {ctx, func(i *ComposeInput) { i.AssigneeID = missing }},
		"no such tag":         {ctx, func(i *ComposeInput) { i.TagIDs = []int64{vip, missing} }},
		"project not allowed": {scoped, func(i *ComposeInput) { i.ProjectID = &ops }},
		"group not allowed":   {scoped, func(i *ComposeInput) { i.GroupID = &night }},
	} {
		in := base()
		c.set(&in)
		if _, err := svc.Compose(c.ctx, in); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if sent != 0 {
		t.Fatalf("%d emails left for refused tickets", sent)
	}
	in = base()
	in.GroupID = &billing
	if _, err := svc.Compose(scoped, in); err != nil {
		t.Fatalf("allowed group refused: %v", err)
	}
	// Moving an existing ticket by group respects the same limits.
	if _, err := svc.UpdateTicket(scoped, id, TicketPatch{GroupID: &billing}); err != nil {
		t.Fatalf("move into an allowed group: %v", err)
	}
	if _, err := svc.UpdateTicket(scoped, id, TicketPatch{GroupID: &night}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("moved into a group outside the scope: %v", err)
	}

	// The agent leaves while the mail is going out: sent once, ticket kept,
	// and the API says created rather than failed.
	sent = 0
	during = func() { pool.Exec(ctx, `UPDATE users SET status='deactivated' WHERE id=$1`, asha) }
	h := &Handler{Svc: svc}
	rec := httptest.NewRecorder()
	h.compose(rec, httptest.NewRequest("POST", "/api/tickets", strings.NewReader(
		`{"mailbox_id":`+itoa(mb.ID)+`,"to":["c@x.io"],"subject":"Race","body":"b","assignee_id":`+itoa(asha)+`}`)))
	if rec.Code != 201 || !strings.Contains(rec.Body.String(), `"properties_saved":false`) || sent != 1 {
		t.Fatalf("race: %d %s, sent %d", rec.Code, rec.Body, sent)
	}
	if n := one(`SELECT count(*) FROM tickets WHERE subject='Race' AND assignee_id IS NULL`); n != 1 {
		t.Fatalf("ticket after the race: %d", n)
	}
	// A person who cannot take tickets is the form's mistake, not a mail failure.
	rec = httptest.NewRecorder()
	h.compose(rec, httptest.NewRequest("POST", "/api/tickets", strings.NewReader(
		`{"mailbox_id":`+itoa(mb.ID)+`,"to":["c@x.io"],"subject":"x","body":"b","assignee_id":`+itoa(gone)+`}`)))
	if rec.Code != 400 {
		t.Fatalf("bad assignee: %d %s", rec.Code, rec.Body)
	}
}
