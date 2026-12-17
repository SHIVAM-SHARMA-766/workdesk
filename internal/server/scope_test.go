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
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/kb"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func ptr[T any](v T) *T { return &v }

// An agent limited to one ticket project, one board and one space sees and
// touches only those, through every list and every by-id endpoint.
func TestScopes(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_scopes")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour, Now: func() time.Time { return clock }}
	hd := &helpdesk.Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()},
		SMTP: func(context.Context, *helpdesk.Mailbox, string, string, []string, []byte) error { return nil }}
	bd := &boards.Service{DB: pool, Tickets: hd}
	kbs := &kb.Service{DB: pool, Tickets: hd, IssueIDByKey: bd.IssueIDByKey, Files: hd.Files}
	ents := entity.Registry{"ticket": hd.ResolveTicket, "issue": bd.ResolveIssue, "page": kbs.ResolvePage}
	cfg := &config.Config{Env: "dev", PublicURL: "https://desk.example", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	mailer := &fakeMailer{}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc, Helpdesk: hd, Boards: bd, KB: kbs, Mailer: mailer,
		Links:  &links.Service{DB: pool, Entities: ents},
		Search: map[string]search.Searcher{"ticket": hd.Search, "issue": bd.Search, "page": kbs.Search}}))
	defer ts.Close()
	newClient := func(ip string) *client {
		jar, _ := cookiejar.New(nil)
		return &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: ip}
	}

	// Two clients' worth of everything.
	pw := "app-password"
	mbA, err := hd.CreateMailbox(ctx, helpdesk.MailboxInput{Email: "acme@example.com", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	mbB, _ := hd.CreateMailbox(ctx, helpdesk.MailboxInput{Email: "globex@example.com", Password: &pw})
	tA, err := hd.Compose(ctx, helpdesk.ComposeInput{MailboxID: mbA.ID, To: []string{"x@acme.io"}, Subject: "Acme zebra outage", Body: "hi"})
	if err != nil {
		t.Fatal(err)
	}
	tB, _ := hd.Compose(ctx, helpdesk.ComposeInput{MailboxID: mbB.ID, To: []string{"y@globex.io"}, Subject: "Globex zebra invoice", Body: "hi"})
	b1, err := bd.CreateProject(ctx, boards.ProjectInput{Key: "ACM", Name: "Acme board"})
	if err != nil {
		t.Fatal(err)
	}
	b2, _ := bd.CreateProject(ctx, boards.ProjectInput{Key: "GLX", Name: "Globex board"})
	i1, _ := bd.CreateIssue(ctx, b1.ID, boards.IssueInput{Title: ptr("Acme zebra task")})
	i2, _ := bd.CreateIssue(ctx, b2.ID, boards.IssueInput{Title: ptr("Globex zebra task")})
	s1, err := kbs.CreateSpace(ctx, kb.SpaceInput{Key: "acme", Name: "Acme docs"})
	if err != nil {
		t.Fatal(err)
	}
	s2, _ := kbs.CreateSpace(ctx, kb.SpaceInput{Key: "globex", Name: "Globex docs"})
	p1, _ := kbs.CreatePage(ctx, kb.PageInput{SpaceID: &s1.ID, Title: ptr("Acme zebra runbook")})
	p2, _ := kbs.CreatePage(ctx, kb.PageInput{SpaceID: &s2.ID, Title: ptr("Globex zebra runbook")})

	const ownerEmail, ownerPw = "owner@example.com", "a-long-test-password"
	svc.CreateOwner(ctx, ownerEmail, ownerPw)
	owner := newClient("203.0.113.30")
	var ownerSeed []byte
	signIn(t, owner, ownerEmail, ownerPw, &clock, &ownerSeed)

	// Validation: empty or unknown items are refused.
	st, body := owner.do("POST", "/api/agents", map[string]any{"email": "a@example.com", "name": "A", "role": "agent", "modules": []string{"tickets"},
		"scopes": map[string][]int64{"tickets": {}}})
	expect(t, st, 400, body, "empty_scope")
	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "a@example.com", "name": "A", "role": "agent", "modules": []string{"tickets"},
		"scopes": map[string][]int64{"tickets": {999999}}})
	expect(t, st, 400, body, "invalid_scope")

	st, body = owner.do("POST", "/api/agents", map[string]any{"email": "a@example.com", "name": "A", "role": "agent",
		"modules": []string{"tickets", "boards", "kb"},
		"scopes":  map[string][]int64{"tickets": {*mbA.ProjectID}, "boards": {b1.ID}, "kb": {s1.ID}}})
	expect(t, st, 201, body, `"scopes"`)
	var inv struct{ Agent struct{ ID int64 } }
	json.Unmarshal(body, &inv)
	tok := token(t, mailer.last(t, "a@example.com").body)
	agent := newClient("203.0.113.31")
	agent.do("POST", "/api/auth/invite/accept", map[string]string{"token": tok, "name": "A", "password": ownerPw})
	clock = clock.Add(30 * time.Second)
	_, body = agent.do("POST", "/api/auth/totp/setup", nil)
	var setup struct{ Secret string }
	json.Unmarshal(body, &setup)
	seed := decodeB32(t, setup.Secret)
	agent.do("POST", "/api/auth/totp/confirm", map[string]string{"code": code(seed, clock)})

	has := func(body []byte, s string) bool { return strings.Contains(string(body), s) }
	mustSee := func(path, yes, no string) {
		t.Helper()
		st, body := agent.do("GET", path, nil)
		if st != 200 || !has(body, yes) || (no != "" && has(body, no)) {
			t.Fatalf("GET %s: want %q not %q, got %d %s", path, yes, no, st, body)
		}
	}
	notFound := func(method, path string, in any) {
		t.Helper()
		st, body := agent.do(method, path, in)
		if st != 404 {
			t.Fatalf("%s %s: want 404, got %d %s", method, path, st, body)
		}
	}

	// Tickets: lists, counts, projects, mailboxes, search.
	mustSee("/api/tickets?view=all", "Acme zebra outage", "Globex")
	mustSee("/api/tickets/counts", `"all":1`, "")
	mustSee("/api/tickets/project-counts", "acme", "globex")
	mustSee("/api/mailboxes", "acme@example.com", "globex@example.com")
	mustSee("/api/search?q=zebra", "Acme zebra outage", "Globex zebra invoice")
	// By id: read, change, reply, tag, create-issue are all 404 for the other client.
	notFound("GET", "/api/tickets/"+itoa(tB), nil)
	notFound("PATCH", "/api/tickets/"+itoa(tB), map[string]any{"priority": "high"})
	notFound("POST", "/api/tickets/"+itoa(tB)+"/notes", map[string]any{"body": "x"})
	notFound("PUT", "/api/tickets/"+itoa(tB)+"/watch", nil)
	notFound("PUT", "/api/tickets/"+itoa(tB)+"/watchers/1", nil)
	notFound("PUT", "/api/tickets/"+itoa(tB)+"/cc", map[string]any{"emails": []string{}})
	notFound("POST", "/api/tickets/"+itoa(tB)+"/merge", map[string]any{"ids": []int64{tA}})
	// Merging the other client's ticket into one of yours: it does not exist for you.
	if st, body := agent.do("POST", "/api/tickets/"+itoa(tA)+"/merge", map[string]any{"ids": []int64{tB}}); st != 400 || !has(body, "not found") {
		t.Fatalf("merge across scope: %d %s", st, body)
	}
	if st, body := agent.do("PUT", "/api/tickets/"+itoa(tA)+"/watch", nil); st != 200 || !has(body, `"name":"A"`) {
		t.Fatalf("watch own ticket: %d %s", st, body)
	}
	st, _ = agent.do("GET", "/api/tickets/"+itoa(tA), nil)
	if st != 200 {
		t.Fatalf("own ticket: %d", st)
	}
	// Moving a ticket into a project they do not have is refused.
	st, body = agent.do("PATCH", "/api/tickets/"+itoa(tA), map[string]any{"project_id": *mbB.ProjectID})
	if st == 200 {
		t.Fatalf("moved into an unseen project: %s", body)
	}
	// Bulk skips the other client's ticket.
	st, body = agent.do("POST", "/api/tickets/bulk", map[string]any{"ids": []int64{tA, tB}, "patch": map[string]any{"priority": "low"}})
	expect(t, st, 200, body, `"updated":1`)
	// Sending from the other client's mailbox is refused.
	st, body = agent.do("POST", "/api/tickets", map[string]any{"mailbox_id": mbB.ID, "to": []string{"z@globex.io"}, "subject": "s", "body": "b"})
	if st == 200 || st == 201 {
		t.Fatalf("composed from an unseen mailbox: %d %s", st, body)
	}

	// Boards.
	mustSee("/api/projects", "Acme board", "Globex board")
	mustSee("/api/search?q=zebra", "Acme zebra task", "Globex zebra task")
	notFound("GET", "/api/projects/"+itoa(b2.ID)+"/board", nil)
	notFound("GET", "/api/issues/"+itoa(i2.ID), nil)
	notFound("GET", "/api/issues/by-key/GLX-1", nil)
	notFound("POST", "/api/projects/"+itoa(b2.ID)+"/issues", map[string]any{"title": "sneak"})
	notFound("POST", "/api/tickets/"+itoa(tA)+"/issue", map[string]any{"project_id": b2.ID})
	notFound("GET", "/api/projects/"+itoa(b2.ID)+"/meta", nil)
	// Task attachments and comments on a board they can't see (WD-7).
	var att, com int64
	sum := strings.Repeat("ab", 32)
	if _, err := pool.Exec(ctx, `INSERT INTO files (sha256, size) VALUES ($1, 1) ON CONFLICT DO NOTHING`, sum); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO issue_attachments (issue_id, file_sha256, filename, content_type, size) VALUES ($1,$2,'x.txt','text/plain',1) RETURNING id`, i2.ID, sum).Scan(&att); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO issue_comments (issue_id, body) VALUES ($1, 'secret') RETURNING id`, i2.ID).Scan(&com); err != nil {
		t.Fatal(err)
	}
	notFound("GET", "/api/issue-attachments/"+itoa(att), nil)
	notFound("DELETE", "/api/issue-attachments/"+itoa(att), nil)
	notFound("PATCH", "/api/comments/"+itoa(com), map[string]any{"body": "edited"})
	notFound("DELETE", "/api/comments/"+itoa(com), nil)
	st, _ = agent.do("GET", "/api/issues/"+itoa(i1.ID), nil)
	if st != 200 {
		t.Fatalf("own issue: %d", st)
	}
	// Agents add tasks to their boards, but making boards or changing columns is admin work.
	st, body = agent.do("POST", "/api/projects/"+itoa(b1.ID)+"/issues", map[string]any{"title": "Agent task"})
	expect(t, st, 201, body, "Agent task")
	st, body = agent.do("POST", "/api/projects", map[string]any{"key": "NEW", "name": "New board"})
	expect(t, st, 403, body, "admin_only")
	st, body = agent.do("POST", "/api/projects/"+itoa(b1.ID)+"/columns", map[string]any{"name": "QA"})
	expect(t, st, 403, body, "admin_only")
	// Reply templates and their folders are admin work too.
	st, body = agent.do("POST", "/api/reply-templates/folders/rename", map[string]any{"from": "Billing", "to": "Payments"})
	expect(t, st, 403, body, "admin_only")

	// Knowledge: no journal (module not given), one space.
	mustSee("/api/kb/spaces", "Acme docs", "Globex docs")
	_, body = agent.do("GET", "/api/kb/spaces", nil)
	if has(body, `"kind":"journal"`) {
		t.Fatalf("journal visible without the module: %s", body)
	}
	mustSee("/api/search?q=zebra", "Acme zebra runbook", "Globex zebra runbook")
	notFound("GET", "/api/kb/pages/"+itoa(p2.ID), nil)
	notFound("GET", "/api/kb/spaces/"+itoa(s2.ID)+"/tree", nil)
	st, body = agent.do("POST", "/api/kb/pages", map[string]any{"space_id": s2.ID, "title": "sneak"})
	expect(t, st, 400, body, "do not have access")
	st, body = agent.do("GET", "/api/kb/daily", nil)
	expect(t, st, 400, body, "journal")
	st, _ = agent.do("GET", "/api/kb/pages/"+itoa(p1.ID), nil)
	if st != 200 {
		t.Fatalf("own page: %d", st)
	}

	// Links never reveal the other client's task.
	if _, err := pool.Exec(ctx, `INSERT INTO links (src_type, src_id, dst_type, dst_id) VALUES ('ticket',$1,'issue',$2), ('ticket',$1,'issue',$3)`, tA, i1.ID, i2.ID); err != nil {
		t.Fatal(err)
	}
	mustSee("/api/links?type=ticket&id="+itoa(tA), "Acme zebra task", "Globex zebra task")
	mustSee("/api/issues?ticket="+itoa(tA), "Acme zebra task", "Globex zebra task")

	// Nor which tasks a ticket of theirs has, even one the person can open.
	if _, err := pool.Exec(ctx, `INSERT INTO links (src_type, src_id, dst_type, dst_id) VALUES ('issue',$1,'ticket',$2)`, i1.ID, tB); err != nil {
		t.Fatal(err)
	}
	if st, body = agent.do("GET", "/api/issues?ticket="+itoa(tB), nil); st != 200 || has(body, "zebra") {
		t.Fatalf("tasks of the other client's ticket: %d %s", st, body)
	}
	if st, body = owner.do("GET", "/api/issues?ticket="+itoa(tB), nil); st != 200 || !has(body, "Acme zebra task") || !has(body, `"column_name":"`) {
		t.Fatalf("owner: tasks of a ticket: %d %s", st, body)
	}
	if st, _ = owner.do("GET", "/api/issues?ticket=abc", nil); st != 400 {
		t.Fatalf("bad ticket number: %d", st)
	}

	// Activity: nothing from the other client's ticket.
	_, body = agent.do("GET", "/api/activity?entity_type=ticket&limit=200", nil)
	if has(body, `"entity_id":`+itoa(tB)+`,`) {
		t.Fatalf("activity leaks the other ticket: %s", body)
	}

	// Assignment: only to people who can see the ticket / board.
	aid := inv.Agent.ID
	st, body = owner.do("PATCH", "/api/tickets/"+itoa(tA), map[string]any{"assignee_id": aid})
	expect(t, st, 200, body, `"assignee_name":"A"`)
	st, body = owner.do("PATCH", "/api/tickets/"+itoa(tB), map[string]any{"assignee_id": aid})
	expect(t, st, 400, body, "cannot see this ticket's client")
	st, body = owner.do("PATCH", "/api/tickets/"+itoa(tB), map[string]any{"assignee_id": 999999})
	expect(t, st, 400, body, "not on the team")
	mustSee("/api/tickets?view=mine", "Acme zebra outage", "Globex")
	mustSee("/api/tickets/counts", `"mine":1`, "")
	mustSee("/api/tickets?view=all&assignee=me", "Acme zebra outage", "")
	st, body = owner.do("GET", "/api/tickets?view=unassigned", nil)
	if has(body, "Acme zebra outage") || !has(body, "Globex zebra invoice") {
		t.Fatalf("unassigned view: %s", body)
	}
	// The assignee hears about it; the assigner does not.
	mustSee("/api/notifications/unread", `"count":1`, "")
	mustSee("/api/notifications", "Acme zebra outage", "")
	st, body = owner.do("GET", "/api/notifications/unread", nil)
	expect(t, st, 200, body, `"count":0`)
	// Taking a ticket yourself makes no notification.
	if st, body := agent.do("PATCH", "/api/tickets/"+itoa(tA), map[string]any{"assignee_id": 0}); st != 200 {
		t.Fatalf("unassign: %d %s", st, body)
	}
	agent.do("PATCH", "/api/tickets/"+itoa(tA), map[string]any{"assignee_id": aid})
	mustSee("/api/notifications/unread", `"count":1`, "")
	_, body = agent.do("GET", "/api/activity?entity_type=ticket&entity_id="+itoa(tA), nil)
	if !has(body, `"assignee":""`) || !has(body, `"assignee":"A"`) {
		t.Fatalf("assignment not in activity: %s", body)
	}
	// Tasks: same rules on boards.
	st, body = owner.do("PATCH", "/api/issues/"+itoa(i1.ID), map[string]any{"assignee_id": aid})
	expect(t, st, 200, body, `"assignee_name":"A"`)
	st, body = owner.do("PATCH", "/api/issues/"+itoa(i2.ID), map[string]any{"assignee_id": aid})
	expect(t, st, 400, body, "cannot see this board")
	mustSee("/api/projects/"+itoa(b1.ID)+"/board?assignee=me&sprint=all", "Acme zebra task", "Agent task")
	mustSee("/api/issues?assignee=me", "Acme zebra task", "")
	mustSee("/api/notifications/unread", `"count":2`, "")
	// Notifications are read one by one or all at once, and only by their owner.
	var notes struct{ Items []struct{ ID int64 } }
	_, body = agent.do("GET", "/api/notifications", nil)
	json.Unmarshal(body, &notes)
	if st, _ := owner.do("POST", "/api/notifications/"+itoa(notes.Items[0].ID)+"/read", nil); st != 404 {
		t.Fatalf("owner read the agent's notification: %d", st)
	}
	if st, _ := agent.do("POST", "/api/notifications/"+itoa(notes.Items[0].ID)+"/read", nil); st != 204 {
		t.Fatalf("read: %d", st)
	}
	mustSee("/api/notifications/unread", `"count":1`, "")
	agent.do("POST", "/api/notifications/read-all", nil)
	mustSee("/api/notifications/unread", `"count":0`, "")

	// Links: never to or from something out of reach, either way.
	st, body = agent.do("POST", "/api/links", map[string]any{"src_type": "ticket", "src_id": tA, "dst_type": "ticket", "dst_id": tB})
	expect(t, st, 404, body, "")
	st, body = agent.do("POST", "/api/tickets/"+itoa(tA)+"/related", map[string]any{"ticket_id": tB})
	expect(t, st, 400, body, "not found")
	st, body = owner.do("POST", "/api/tickets/"+itoa(tA)+"/related", map[string]any{"ticket_id": tB})
	if st != 204 {
		t.Fatalf("owner link: %d %s", st, body)
	}
	var lid int64
	if err := pool.QueryRow(ctx, `SELECT id FROM links WHERE src_type='ticket' AND dst_type='ticket' AND src_id=$1 AND dst_id=$2`, min(tA, tB), max(tA, tB)).Scan(&lid); err != nil {
		t.Fatal(err)
	}
	st, body = agent.do("DELETE", "/api/links/"+itoa(lid), nil)
	expect(t, st, 404, body, "")
	_, body = agent.do("GET", "/api/tickets/"+itoa(tA)+"/related", nil)
	if has(body, "Globex") {
		t.Fatalf("out-of-scope related ticket shown: %s", body)
	}
	st, body = agent.do("DELETE", "/api/tickets/"+itoa(tA)+"/related/"+itoa(tB), nil)
	expect(t, st, 404, body, "")
	owner.do("DELETE", "/api/tickets/"+itoa(tA)+"/related/"+itoa(tB), nil)

	// Trash: agents move their own tickets there and back; nothing else
	// changes a ticket in Trash; only admins delete for good.
	st, body = agent.do("POST", "/api/tickets/trash", map[string]any{"ids": []int64{tA, tB}})
	expect(t, st, 200, body, `"changed":1`)
	mustSee("/api/tickets?view=trash", "Acme zebra outage", "")
	st, body = agent.do("POST", "/api/tickets/"+itoa(tA)+"/notes", map[string]any{"body": "still here?"})
	expect(t, st, 409, body, "trashed")
	st, body = agent.do("PATCH", "/api/tickets/"+itoa(tA), map[string]any{"status": "resolved"})
	expect(t, st, 409, body, "trashed")
	st, body = agent.do("PATCH", "/api/tickets/"+itoa(tA), map[string]any{"unread": false})
	expect(t, st, 200, body, `"deleted_at"`)
	if st, _ := agent.do("PUT", "/api/tickets/"+itoa(tA)+"/presence", map[string]any{"state": "viewing"}); st >= 400 {
		t.Fatalf("presence on a trashed ticket: %d", st)
	}
	st, body = agent.do("POST", "/api/tickets/purge", map[string]any{"ids": []int64{tA}})
	expect(t, st, 403, body, "admin_only")
	st, body = agent.do("POST", "/api/tickets/empty-trash", nil)
	expect(t, st, 403, body, "admin_only")
	st, body = agent.do("POST", "/api/tickets/restore", map[string]any{"ids": []int64{tA}})
	expect(t, st, 200, body, `"changed":1`)
	st, body = agent.do("POST", "/api/tickets/"+itoa(tA)+"/notes", map[string]any{"body": "back again"})
	if st >= 400 {
		t.Fatalf("note after restore: %d %s", st, body)
	}

	// Widening to all ticket projects takes effect on the next request.
	st, body = owner.do("PATCH", "/api/agents/"+itoa(inv.Agent.ID), map[string]any{"name": "A", "role": "agent",
		"modules": []string{"tickets", "boards", "kb"}, "scopes": map[string][]int64{"boards": {b1.ID}, "kb": {s1.ID}}})
	expect(t, st, 200, body, `"scopes":{"boards"`)
	mustSee("/api/tickets?view=all", "Globex zebra invoice", "")
	st, _ = agent.do("GET", "/api/tickets/"+itoa(tB), nil)
	if st != 200 {
		t.Fatalf("after widening: %d", st)
	}
	// Owner sees everything regardless.
	st, body = owner.do("GET", "/api/projects", nil)
	if !has(body, "Globex board") {
		t.Fatalf("owner lost a board: %d %s", st, body)
	}
}
