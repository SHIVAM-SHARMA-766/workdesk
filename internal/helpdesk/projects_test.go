package helpdesk

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func i64(v int64) *int64 { return &v }

func TestProjectsGroupsRouting(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_projects")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	imapUser, dial := fakeIMAP(t, "ops@gmail.com", "pw")
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, IMAP: dial, ProxyKey: key}
	h := &Handler{Svc: svc}
	pw := "pw"

	// A new mailbox gets its own ticket project named after it, and no board project.
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "ops@gmail.com", DisplayName: "dev2ops Support", Password: &pw, Signature: "-- Ops"})
	if err != nil || mb.ProjectID == nil {
		t.Fatalf("create mailbox: %+v %v", mb, err)
	}
	var pkey string
	var boardProjects int
	_ = pool.QueryRow(ctx, `SELECT key, (SELECT count(*) FROM projects) FROM ticket_projects p WHERE id=$1`, *mb.ProjectID).Scan(&pkey, &boardProjects)
	if pkey != "DEV2OPS" || boardProjects != 0 {
		t.Fatalf("auto project: key=%s board projects=%d", pkey, boardProjects)
	}
	// Mailboxes are not capped at four.
	for i := 0; i < 5; i++ {
		e := "extra" + string(rune('a'+i)) + "@gmail.com"
		if _, err := svc.CreateMailbox(ctx, MailboxInput{Email: e, Password: &pw}); err != nil {
			t.Fatalf("mailbox %d: %v", i+2, err)
		}
	}
	project := *mb.ProjectID

	// Partial PATCH keeps name, colour and signature (regression).
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("PATCH", "/api/mailboxes/x", strings.NewReader(`{"enabled":false}`))
	req.SetPathValue("id", itoa(mb.ID))
	h.updateMailbox(rec, req)
	if got, _ := svc.Mailbox(ctx, mb.ID); rec.Code != 200 || got.DisplayName != "dev2ops Support" || got.Signature != "-- Ops" || got.Enabled {
		t.Fatalf("partial patch: %d %+v", rec.Code, got)
	}
	_, _ = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Email: mb.Email, DisplayName: mb.DisplayName, Signature: mb.Signature, Enabled: boolp(true)})

	// Groups.
	gh, err := svc.CreateGroup(ctx, GroupInput{ProjectID: project, Name: sptr("GitHub"), Color: sptr("#24292f")})
	if err != nil {
		t.Fatal(err)
	}
	sec, _ := svc.CreateGroup(ctx, GroupInput{ProjectID: project, Name: sptr("Security")})
	if _, err := svc.CreateGroup(ctx, GroupInput{ProjectID: project, Name: sptr("github")}); err == nil || !strings.Contains(err.Error(), "already") {
		t.Fatalf("duplicate group name accepted: %v", err)
	}
	if _, err := svc.CreateGroup(ctx, GroupInput{ProjectID: 99999, Name: sptr("X")}); err == nil {
		t.Fatal("group on missing project accepted")
	}
	otherProject := mustProject(t, pool, "CLIENT", "Acme client")
	acme, _ := svc.CreateGroup(ctx, GroupInput{ProjectID: otherProject, Name: sptr("Invoices")})

	// Rules: route GitHub mail to the GitHub group; "any" rule for security words.
	for _, r := range []Rule{
		{Name: "GitHub", Enabled: true, Conditions: []Condition{{Field: "from", Op: "contains_any", Value: "github.com, gitlab.com"}},
			Actions: []Action{{Type: "set_group", Value: itoa(gh.ID)}}},
		{Name: "Security", Enabled: true, MatchAny: true, Conditions: []Condition{
			{Field: "subject", Op: "contains", Value: "cve"}, {Field: "subject", Op: "contains", Value: "vulnerability"}},
			Actions: []Action{{Type: "set_group", Value: itoa(sec.ID)}, {Type: "set_priority", Value: "high"}}},
	} {
		if err := r.validate(); err != nil {
			t.Fatal(err)
		}
		rr := saveRuleHTTP(t, h, r)
		if rr.Code != 201 || !strings.Contains(rr.Body.String(), `"match_any":`+map[bool]string{true: "true", false: "false"}[r.MatchAny]) {
			t.Fatalf("save rule: %d %s", rr.Code, rr.Body)
		}
	}

	now := time.Now().UTC().Truncate(time.Second)
	mail := func(id, from, subject, inReplyTo string, at time.Time) {
		extra := ""
		if inReplyTo != "" {
			extra = "In-Reply-To: <" + inReplyTo + ">\n"
		}
		appendMsg(t, imapUser, "From: "+from+"\nTo: ops@gmail.com\nSubject: "+subject+"\nMessage-ID: <"+id+">\n"+extra+
			"Date: "+at.Format(time.RFC1123Z)+"\n\nbody", at)
	}
	mail("gh1@x", "GitHub <noreply@github.com>", "[repo] PR #12 opened", "", now.Add(-3*time.Hour))
	mail("sec1@x", "Scanner <alerts@scan.io>", "New Vulnerability found", "", now.Add(-2*time.Hour))
	mail("misc1@x", "Ravi <ravi@example.com>", "Lunch?", "", now.Add(-1*time.Hour))
	mail("old1@x", "Old Friend <old@example.com>", "From before connecting", "", now.Add(-5*24*time.Hour))
	cur, _ := svc.Mailbox(ctx, mb.ID)
	if n, err := svc.SyncMailbox(ctx, cur); err != nil || n != 4 {
		t.Fatalf("sync: %d %v", n, err)
	}
	ticketBy := func(subject string) Ticket {
		t.Helper()
		res, _ := svc.ListTickets(ctx, ListFilter{View: "all", Query: subject})
		for _, tk := range res.Items {
			if tk.Subject == subject {
				return tk
			}
		}
		t.Fatalf("no ticket %q", subject)
		return Ticket{}
	}
	ghT, secT, miscT := ticketBy("[repo] PR #12 opened"), ticketBy("New Vulnerability found"), ticketBy("Lunch?")
	if old := ticketBy("From before connecting"); old.SLADueAt != nil || miscT.SLADueAt == nil {
		t.Fatalf("backlog should have no SLA, live mail should: old=%v live=%v", old.SLADueAt, miscT.SLADueAt)
	} else if _, err := svc.UpdateTicket(ctx, old.ID, TicketPatch{Status: sptr("spam")}); err != nil { // keep later counts simple
		t.Fatal(err)
	}
	if ghT.GroupName != "GitHub" || ghT.ProjectID == nil || *ghT.ProjectID != project || ghT.ProjectKey != "DEV2OPS" {
		t.Fatalf("github routing: %+v", ghT)
	}
	if secT.GroupName != "Security" || secT.Priority != "high" {
		t.Fatalf("any-rule routing: %+v", secT)
	}
	if miscT.GroupID != nil || miscT.ProjectID == nil || *miscT.ProjectID != project {
		t.Fatalf("unmatched mail should land ungrouped in the mailbox project: %+v", miscT)
	}

	// Manual transfer to another project's group; a later reply must not undo it.
	if _, err := svc.UpdateTicket(ctx, ghT.ID, TicketPatch{GroupID: &acme.ID}); err != nil {
		t.Fatal(err)
	}
	mail("gh2@x", "GitHub <noreply@github.com>", "Re: [repo] PR #12 opened", "gh1@x", now)
	cur, _ = svc.Mailbox(ctx, mb.ID)
	if _, err := svc.SyncMailbox(ctx, cur); err != nil {
		t.Fatal(err)
	}
	if got := ticketBy("[repo] PR #12 opened"); got.GroupID == nil || *got.GroupID != acme.ID || *got.ProjectID != otherProject || got.MessageCount != 2 {
		t.Fatalf("reply undid a manual transfer: %+v", got)
	}
	// Project change drops a group from the old project; bad combos are refused.
	if _, err := svc.UpdateTicket(ctx, secT.ID, TicketPatch{ProjectID: &otherProject}); err != nil {
		t.Fatal(err)
	}
	if got := ticketBy("New Vulnerability found"); got.GroupID != nil || *got.ProjectID != otherProject {
		t.Fatalf("project transfer kept a foreign group: %+v", got)
	}
	if _, err := svc.UpdateTicket(ctx, secT.ID, TicketPatch{ProjectID: &project, GroupID: &acme.ID}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("group from another project accepted: %v", err)
	}
	if _, err := svc.UpdateTicket(ctx, secT.ID, TicketPatch{ProjectID: i64(0)}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("ticket left without a project: %v", err)
	}

	// Filters: project, ungrouped, statuses, priorities, sort.
	res, _ := svc.ListTickets(ctx, ListFilter{View: "all", ProjectID: project, GroupID: -1})
	if len(res.Items) != 1 || res.Items[0].ID != miscT.ID {
		t.Fatalf("ungrouped filter: %+v", res.Items)
	}
	res, _ = svc.ListTickets(ctx, ListFilter{Statuses: []string{"new", "open"}, Priorities: []string{"high"}})
	if len(res.Items) != 1 || res.Items[0].ID != secT.ID {
		t.Fatalf("status+priority filter: %+v", res.Items)
	}
	res, _ = svc.ListTickets(ctx, ListFilter{View: "all", Sort: "priority", Limit: 1})
	if len(res.Items) != 1 || res.Items[0].Priority != "high" || res.NextCursor != "o1" {
		t.Fatalf("priority sort: %+v next=%q", res.Items, res.NextCursor)
	}
	if res2, _ := svc.ListTickets(ctx, ListFilter{View: "all", Sort: "priority", Limit: 1, Cursor: res.NextCursor}); len(res2.Items) != 1 || res2.Items[0].ID == res.Items[0].ID {
		t.Fatalf("offset paging: %+v", res2.Items)
	}

	// Bulk: move two tickets into Security and resolve them.
	n, err := svc.Bulk(ctx, BulkInput{IDs: []int64{miscT.ID, secT.ID, 999999}, Patch: TicketPatch{GroupID: &sec.ID, Status: sptr("resolved")}})
	if err != nil || n != 2 {
		t.Fatalf("bulk: %d %v", n, err)
	}
	if got := ticketBy("Lunch?"); got.GroupName != "Security" || got.Status != "resolved" {
		t.Fatalf("bulk result: %+v", got)
	}

	// Run a rule on existing tickets.
	var ruleID int64
	_ = pool.QueryRow(ctx, `SELECT id FROM automation_rules WHERE name='GitHub'`).Scan(&ruleID)
	if _, err := svc.UpdateTicket(ctx, ghT.ID, TicketPatch{ProjectID: &project, GroupID: i64(0)}); err != nil {
		t.Fatal(err)
	}
	if n, err := svc.RunRuleOnExisting(ctx, ruleID, false); err != nil || n != 1 {
		t.Fatalf("run on existing: %d %v", n, err)
	}
	if got := ticketBy("[repo] PR #12 opened"); got.GroupName != "GitHub" {
		t.Fatalf("run on existing did not route: %+v", got)
	}

	// Counts and group delete (tickets stay in the project, ungrouped).
	pcs, _ := svc.ProjectCounts(ctx)
	found := false
	for _, pc := range pcs {
		if pc.ProjectID == project {
			found = pc.Open == 1 && pc.Mailboxes == 1
		}
	}
	if !found {
		t.Fatalf("project counts: %+v", pcs)
	}
	if err := svc.DeleteGroup(ctx, gh.ID); err != nil {
		t.Fatal(err)
	}
	if got := ticketBy("[repo] PR #12 opened"); got.GroupID != nil || *got.ProjectID != project {
		t.Fatalf("group delete: %+v", got)
	}

	// Project CRUD: key clash, rename, delete only when empty.
	if _, err := svc.CreateProject(ctx, ProjectInput{Name: sptr("Clash"), Key: sptr("CLIENT")}); err == nil || !strings.Contains(err.Error(), "already used") {
		t.Fatalf("duplicate key accepted: %v", err)
	}
	empty, err := svc.CreateProject(ctx, ProjectInput{Name: sptr("Suzuki Digital")})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.UpdateProject(ctx, empty, ProjectInput{Name: sptr("Suzuki"), Color: sptr("#16a34a")}); err != nil {
		t.Fatal(err)
	}
	if err := svc.DeleteProject(ctx, project); err == nil {
		t.Fatal("deleted a project that a mailbox uses")
	}
	if err := svc.DeleteProject(ctx, empty); err != nil {
		t.Fatalf("delete empty project: %v", err)
	}

	// Preview is a dry run: it counts matches and changes nothing.
	before := ticketBy("Lunch?")
	if n, sample, err := svc.PreviewRule(ctx, Rule{Name: "p", Conditions: []Condition{{Field: "from", Op: "contains", Value: "ravi@"}},
		Actions: []Action{{Type: "set_status", Value: "spam"}}}); err != nil || n != 1 || len(sample) != 1 || sample[0].Subject != "Lunch?" {
		t.Fatalf("preview: %d %+v %v", n, sample, err)
	}
	if after := ticketBy("Lunch?"); after.Status != before.Status {
		t.Fatal("preview changed a ticket")
	}

	// Triage file: groups + rules applied idempotently, then all rules re-run in order with stop.
	cfgJSON := `{"projects":[{"key":"DEV2OPS","groups":[{"name":"Code","color":"#24292f"},{"name":"Misc"}]}],
	  "rules":[
	    {"name":"code","mailbox":"ops@gmail.com","stop":true,"conditions":[{"field":"from","op":"contains","value":"github.com"}],
	     "actions":[{"type":"set_group","group":"DEV2OPS/Code"}]},
	    {"name":"catch-all","mailbox":"ops@gmail.com","conditions":[{"field":"from","op":"contains","value":"@"}],
	     "actions":[{"type":"set_group","group":"DEV2OPS/Misc"}]}]}`
	var cfg TriageConfig
	if err := json.Unmarshal([]byte(cfgJSON), &cfg); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if g, n, err := svc.ApplyTriage(ctx, cfg); err != nil || g != 2 || n != 2 {
			t.Fatalf("apply #%d: %d groups %d rules %v", i+1, g, n, err)
		}
	}
	var nGroups, nRules int
	_ = pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM ticket_groups WHERE name IN ('Code','Misc')), (SELECT count(*) FROM automation_rules WHERE name IN ('code','catch-all'))`).Scan(&nGroups, &nRules)
	if nGroups != 2 || nRules != 2 {
		t.Fatalf("apply not idempotent: %d groups, %d rules", nGroups, nRules)
	}
	if _, err := svc.UpdateTicket(ctx, ghT.ID, TicketPatch{ProjectID: &project, GroupID: i64(0)}); err != nil {
		t.Fatal(err)
	}
	if n, err := svc.RunAllRulesOnExisting(ctx, true); err != nil || n == 0 {
		t.Fatalf("run all: %d %v", n, err)
	}
	if got := ticketBy("[repo] PR #12 opened"); got.GroupName != "Code" {
		t.Fatalf("stop rule should win over the catch-all: %+v", got)
	}
	bad := TriageConfig{}
	_ = json.Unmarshal([]byte(`{"rules":[{"name":"x","conditions":[{"field":"from","op":"contains","value":"a"}],"actions":[{"type":"set_group","group":"DEV2OPS/Nope"}]}]}`), &bad)
	if _, _, err := svc.ApplyTriage(ctx, bad); err == nil {
		t.Fatal("rule pointing at a missing group accepted")
	}

	// Moving the mailbox to another project takes its untransferred tickets along.
	if _, err := svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Email: mb.Email, ProjectID: &otherProject}); err != nil {
		t.Fatal(err)
	}
	if got := ticketBy("[repo] PR #12 opened"); *got.ProjectID != otherProject {
		t.Fatalf("mailbox move did not carry tickets: %+v", got)
	}
}

func sptr(s string) *string { return &s }
func boolp(b bool) *bool    { return &b }

func mustProject(t *testing.T, pool *pgxpool.Pool, key, name string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(), `INSERT INTO ticket_projects (key, name) VALUES ($1,$2) RETURNING id`, key, name).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func saveRuleHTTP(t *testing.T, h *Handler, r Rule) *httptest.ResponseRecorder {
	t.Helper()
	b, _ := json.Marshal(r)
	rec := httptest.NewRecorder()
	h.saveRule(rec, httptest.NewRequest("POST", "/api/automation-rules", bytes.NewReader(b)))
	return rec
}

// Archiving hides a client; the archived list shows it and it can come back.
// A group can be made with auto-resolve already on.
func TestArchivedClientsAndGroupAutoResolve(t *testing.T) {
	ctx := context.Background()
	svc := &Service{DB: testdb.New(t, "helpdesk_archived")}
	id, err := svc.CreateProject(ctx, ProjectInput{Name: sptr("Old client")})
	if err != nil {
		t.Fatal(err)
	}
	has := func(archived bool) bool {
		ps, err := svc.projectCounts(ctx, archived)
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range ps {
			if p.ProjectID == id {
				return true
			}
		}
		return false
	}
	for _, archived := range []bool{true, false} {
		if err := svc.UpdateProject(ctx, id, ProjectInput{Archived: &archived}); err != nil {
			t.Fatal(err)
		}
		if has(true) != archived || has(false) == archived {
			t.Fatalf("archived=%v: in archived list %v, in live list %v", archived, has(true), has(false))
		}
	}
	days, off := 7, -1
	g, err := svc.CreateGroup(ctx, GroupInput{ProjectID: id, Name: sptr("News"), AutoResolve: &days})
	if err != nil || g.AutoResolve == nil || *g.AutoResolve != 7 {
		t.Fatalf("auto-resolve not kept: %+v %v", g, err)
	}
	if g, err = svc.CreateGroup(ctx, GroupInput{ProjectID: id, Name: sptr("Bugs"), AutoResolve: &off}); err != nil || g.AutoResolve != nil {
		t.Fatalf("auto-resolve should be off: %+v %v", g, err)
	}
}
