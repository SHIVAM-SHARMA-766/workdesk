package server

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/boards"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/kb"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// A task made from a ticket stays in step with it: task comments become
// private notes on the ticket (with author and a link back), and the
// ticket's emails show on the task — only for people who may see them.
func TestTicketTaskSync(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_sync")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour, Now: func() time.Time { return clock }}
	hd := &helpdesk.Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()},
		SMTP: func(context.Context, *helpdesk.Mailbox, string, string, []string, []byte) error { return nil }}
	bd := &boards.Service{DB: pool, Tickets: hd}
	kbs := &kb.Service{DB: pool, Tickets: hd, IssueIDByKey: bd.IssueIDByKey, Files: hd.Files}
	ents := entity.Registry{"ticket": hd.ResolveTicket, "issue": bd.ResolveIssue}
	cfg := &config.Config{Env: "dev", PublicURL: "https://desk.example", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	mailer := &fakeMailer{}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc, Helpdesk: hd, Boards: bd, KB: kbs, Mailer: mailer, Links: &links.Service{DB: pool, Entities: ents}}))
	defer ts.Close()
	newClient := func(ip string) *client {
		jar, _ := cookiejar.New(nil)
		return &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: ip}
	}
	pw := "app-password"
	mbA, _ := hd.CreateMailbox(ctx, helpdesk.MailboxInput{Email: "acme@example.com", Password: &pw})
	mbB, _ := hd.CreateMailbox(ctx, helpdesk.MailboxInput{Email: "globex@example.com", Password: &pw})
	tk, err := hd.Compose(ctx, helpdesk.ComposeInput{MailboxID: mbA.ID, To: []string{"ravi@acme.io"}, Subject: "VPN down", Body: "Is the VPN back?"})
	if err != nil {
		t.Fatal(err)
	}
	board, _ := bd.CreateProject(ctx, boards.ProjectInput{Key: "OPS", Name: "Ops"})

	const ownerEmail, opw = "owner@example.com", "a-long-test-password"
	svc.CreateOwner(ctx, ownerEmail, opw)
	owner := newClient("203.0.113.50")
	var seed []byte
	signIn(t, owner, ownerEmail, opw, &clock, &seed)
	owner.do("PATCH", "/api/auth/profile", map[string]any{"name": "Shivam"})

	// Task from the ticket (linked both ways).
	st, body := owner.do("POST", "/api/tickets/"+itoa(tk)+"/issue", map[string]any{"project_id": board.ID})
	expect(t, st, 201, body, `"key"`)
	var issue struct{ ID int64 }
	json.Unmarshal(body, &issue)

	// A comment on the task lands on the ticket as a private note.
	st, body = owner.do("POST", "/api/issues/"+itoa(issue.ID)+"/comments", map[string]any{"body": "Restarted the gateway, monitoring."})
	expect(t, st, 201, body, `"author_name":"Shivam"`)
	_, body = owner.do("GET", "/api/tickets/"+itoa(tk)+"?peek=1", nil)
	if !strings.Contains(string(body), `"direction":"note"`) || !strings.Contains(string(body), "Restarted the gateway") ||
		!strings.Contains(string(body), `"from_issue_key":"OPS-1"`) || !strings.Contains(string(body), `"author_name":"Shivam"`) {
		t.Fatalf("ticket did not get the task note: %s", body)
	}

	// A reply on the ticket shows on the task's thread; the copied note does not.
	st, body = owner.do("POST", "/api/tickets/"+itoa(tk)+"/reply", map[string]any{"body": "Fixed, please try again."})
	if st != 200 && st != 201 {
		t.Fatalf("reply: %d %s", st, body)
	}
	st, body = owner.do("GET", "/api/thread/issue/"+itoa(issue.ID), nil)
	expect(t, st, 200, body, "Fixed, please try again.")
	if !strings.Contains(string(body), "Is the VPN back?") || strings.Contains(string(body), "Restarted the gateway") {
		t.Fatalf("thread: %s", body)
	}
	if !strings.Contains(string(body), `"subject":"VPN down"`) {
		t.Fatalf("thread tickets: %s", body)
	}
	// The task's ticket card needs the ticket's own fields.
	for _, f := range []string{`"group_name":`, `"status":"`, `"sla_policy_name":`, `"assignee_name":`, `"requester_email":`} {
		if !strings.Contains(string(body), f) {
			t.Fatalf("thread ticket misses %s: %s", f, body)
		}
	}
	// The reply records who sent it.
	_, body = owner.do("GET", "/api/tickets/"+itoa(tk)+"?peek=1", nil)
	if !strings.Contains(string(body), `"direction":"out"`) || strings.Count(string(body), `"author_name":"Shivam"`) < 2 {
		t.Fatalf("reply author missing: %s", body)
	}

	// People who cannot see the ticket get an empty thread.
	invite := func(email string, modules []string, scopes map[string][]int64) *client {
		st, body := owner.do("POST", "/api/agents", map[string]any{"email": email, "name": email, "role": "agent", "modules": modules, "scopes": scopes})
		expect(t, st, 201, body, "invited")
		c := newClient("203.0.113." + itoa(int64(51+len(email)%50)))
		c.do("POST", "/api/auth/invite/accept", map[string]string{"token": token(t, mailer.last(t, email).body), "name": email, "password": opw})
		clock = clock.Add(30 * time.Second)
		_, body = c.do("POST", "/api/auth/totp/setup", nil)
		var setup struct{ Secret string }
		json.Unmarshal(body, &setup)
		c.do("POST", "/api/auth/totp/confirm", map[string]string{"code": code(decodeB32(t, setup.Secret), clock)})
		return c
	}
	boardsOnly := invite("b@example.com", []string{"boards"}, nil)
	otherClient := invite("other@example.com", []string{"boards", "tickets"}, map[string][]int64{"tickets": {*mbB.ProjectID}})
	for _, c := range []*client{boardsOnly, otherClient} {
		st, body := c.do("GET", "/api/thread/issue/"+itoa(issue.ID), nil)
		if st != 200 || strings.Contains(string(body), "VPN") {
			t.Fatalf("thread visible without ticket access: %d %s", st, body)
		}
	}
	// Their comments still reach the ticket (the sync is the system's).
	st, body = boardsOnly.do("POST", "/api/issues/"+itoa(issue.ID)+"/comments", map[string]any{"body": "Ops checked too."})
	expect(t, st, 201, body, "Ops checked too.")
	_, body = owner.do("GET", "/api/tickets/"+itoa(tk)+"?peek=1", nil)
	if !strings.Contains(string(body), "Ops checked too.") {
		t.Fatalf("second comment not synced: %s", body)
	}
}
