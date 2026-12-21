package helpdesk

import (
	"context"
	"crypto/rand"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestTeamsNotificationsMentions(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_teams")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock },
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { return nil }}
	pw := "pw"
	mb, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", Password: &pw})
	other, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "sales@acme.io", Password: &pw})
	person := func(email, role, modules string) int64 {
		var id int64
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules) VALUES ($1,'x',$2,$3,$4) RETURNING id`,
			email, strings.Split(email, "@")[0], role, modules).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	asha := person("asha@acme.io", "agent", "{tickets}")
	ravi := person("ravi@acme.io", "agent", "{tickets}")
	meera := person("meera@acme.io", "agent", "{tickets}")
	viewer := person("vic@acme.io", "viewer", "{tickets}")
	boardsOnly := person("bo@acme.io", "agent", "{boards}")
	name := func(s string) *string { return &s }
	g, err := svc.CreateGroup(ctx, GroupInput{Name: name("Security"), ProjectID: *other.ProjectID})
	if err != nil {
		t.Fatal(err)
	}

	// Validation.
	ids := func(v ...int64) *[]int64 { return &v }
	for _, bad := range []TeamInput{
		{},
		{Name: name("L1"), Members: ids(asha), LeadID: &ravi},
		{Name: name("L1"), Members: ids(viewer)},
		{Name: name("L1"), Members: ids(boardsOnly)},
		{Name: name("L1"), ProjectIDs: ids(99999)},
		{Name: name("L1"), Color: name("red")},
	} {
		if _, err := svc.SaveTeam(ctx, 0, bad); err == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
	l1, err := svc.SaveTeam(ctx, 0, TeamInput{Name: name("L1"), Members: ids(asha, ravi), LeadID: &asha, ProjectIDs: ids(*mb.ProjectID)})
	if err != nil {
		t.Fatal(err)
	}
	soc, err := svc.SaveTeam(ctx, 0, TeamInput{Name: name("SOC"), Members: ids(meera), GroupIDs: ids(g.ID)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SaveTeam(ctx, 0, TeamInput{Name: name("l1")}); err == nil {
		t.Fatal("duplicate name accepted")
	}

	notes := func(uid int64, kind string) []string {
		rows, _ := pool.Query(ctx, `SELECT title || ' | ' || body FROM notifications WHERE user_id=$1 AND kind=$2 ORDER BY id`, uid, kind)
		out, _ := pgx.CollectRows(rows, pgx.RowTo[string])
		return out
	}
	n := 0
	inbound := func(m *Mailbox, subject, inReplyTo string) int64 {
		n++
		raw := fmt.Sprintf("From: Cust <cust@c.io>\r\nTo: %s\r\nSubject: %s\r\nMessage-ID: <t%d@c.io>\r\nDate: %s\r\n", m.Email, subject, n, clock.Format(time.RFC1123Z))
		if inReplyTo != "" {
			raw += "In-Reply-To: " + inReplyTo + "\r\n"
		}
		res, err := svc.Ingest(ctx, m, int64(n), []byte(raw+"\r\nhi\r\n"), IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return res.TicketID
	}

	// A new ticket tells the team covering its project (not other teams).
	t1 := inbound(mb, "Login broken", "")
	if len(notes(asha, "ticket_new")) != 1 || len(notes(ravi, "ticket_new")) != 1 || len(notes(meera, "ticket_new")) != 0 {
		t.Fatal("new-ticket notifications")
	}
	if got := notes(asha, "ticket_new")[0]; !strings.Contains(got, "Login broken") || !strings.Contains(got, "New ticket from Cust") {
		t.Fatalf("text: %s", got)
	}
	d, _ := svc.GetTicket(ctx, t1, false)
	if len(d.Teams) != 1 || d.Teams[0].Name != "L1" {
		t.Fatalf("ticket teams: %+v", d.Teams)
	}

	// A reply while unassigned goes to the team; once owned, to the owner only.
	inbound(mb, "Re: Login broken", "<t1@c.io>")
	if len(notes(ravi, "ticket_reply")) != 1 {
		t.Fatal("reply to team")
	}
	asg := ravi
	actx := access.WithUser(ctx, asha)
	if _, err := svc.UpdateTicket(actx, t1, TicketPatch{AssigneeID: &asg}); err != nil {
		t.Fatal(err)
	}
	inbound(mb, "Re: Login broken", "<t2@c.io>")
	if len(notes(ravi, "ticket_reply")) != 2 || len(notes(asha, "ticket_reply")) != 1 {
		t.Fatalf("reply to owner: ravi %d asha %d", len(notes(ravi, "ticket_reply")), len(notes(asha, "ticket_reply")))
	}

	// Away people hear nothing new and are skipped by round-robin.
	if _, err := pool.Exec(ctx, `UPDATE users SET away=true, away_until=$2 WHERE id=$1`, asha, clock.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	t2 := inbound(mb, "Second", "")
	if len(notes(asha, "ticket_new")) != 1 || len(notes(ravi, "ticket_new")) != 2 {
		t.Fatal("away member was told about a new ticket")
	}
	rule := Rule{Name: "Share L1", Conditions: []Condition{{Field: "subject", Op: "contains", Value: "x"}}, Actions: []Action{{Type: "assign_team", Value: fmt.Sprint(l1.ID)}}}
	if err := rule.validate(); err != nil {
		t.Fatal(err)
	}
	run := func(id int64) int64 {
		if err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { return runRule(ctx, tx, rule, id, true) }); err != nil {
			t.Fatal(err)
		}
		var a *int64
		pool.QueryRow(ctx, `SELECT assignee_id FROM tickets WHERE id=$1`, id).Scan(&a)
		if a == nil {
			return 0
		}
		return *a
	}
	if got := run(t2); got != ravi {
		t.Fatalf("away skipped: got %d want ravi %d", got, ravi)
	}
	pool.Exec(ctx, `UPDATE users SET away=false WHERE id=$1`, asha)
	var turns []int64
	for i := 0; i < 3; i++ {
		turns = append(turns, run(inbound(mb, fmt.Sprintf("Turn %d", i), "")))
	}
	if !slices.Equal(turns, []int64{asha, ravi, asha}) {
		t.Fatalf("team round-robin: %v (asha %d ravi %d)", turns, asha, ravi)
	}
	// A rule assignment is not followed by a team "new ticket" note when the rule runs at ingest.
	if _, err := pool.Exec(ctx, `INSERT INTO automation_rules (name, enabled, position, conditions, actions, stop)
		VALUES ('Share L1', true, 0, '[{"field":"subject","op":"contains","value":"auto"}]', $1, false)`,
		fmt.Sprintf(`[{"type":"assign_team","value":"%d"}]`, l1.ID)); err != nil {
		t.Fatal(err)
	}
	before := len(notes(ravi, "ticket_new")) + len(notes(asha, "ticket_new"))
	auto := inbound(mb, "auto routed", "")
	d, _ = svc.GetTicket(ctx, auto, false)
	if d.Ticket.AssigneeID == nil || len(notes(ravi, "ticket_new"))+len(notes(asha, "ticket_new")) != before {
		t.Fatal("assigned-at-ingest ticket still announced to the team")
	}

	// A team that shares new tickets in turn hands them out itself.
	yes, no := true, false
	if got, err := svc.SaveTeam(ctx, l1.ID, TeamInput{AutoAssign: &yes}); err != nil || !got.AutoAssign {
		t.Fatalf("auto-assign on: %+v %v", got, err)
	}
	before = len(notes(ravi, "ticket_new")) + len(notes(asha, "ticket_new"))
	var owners []int64
	for i := 0; i < 2; i++ {
		d, _ = svc.GetTicket(ctx, inbound(mb, fmt.Sprintf("In turn %d", i), ""), false)
		if d.Ticket.AssigneeID == nil {
			t.Fatal("team did not assign a new ticket")
		}
		owners = append(owners, *d.Ticket.AssigneeID)
	}
	if owners[0] == owners[1] || len(notes(ravi, "ticket_new"))+len(notes(asha, "ticket_new")) != before {
		t.Fatalf("in turn: %v, new-ticket notes %d→%d", owners, before, len(notes(ravi, "ticket_new"))+len(notes(asha, "ticket_new")))
	}
	if got := notes(owners[1], "ticket_assigned"); len(got) == 0 || !strings.Contains(got[len(got)-1], "L1 shares new tickets in turn") {
		t.Fatalf("assigned note: %v", got)
	}
	// Tickets other teams cover are not touched.
	d, _ = svc.GetTicket(ctx, inbound(other, "Sales question", ""), false)
	if d.Ticket.AssigneeID != nil {
		t.Fatal("assigned a ticket the team does not cover")
	}
	if _, err := svc.SaveTeam(ctx, l1.ID, TeamInput{AutoAssign: &no}); err != nil {
		t.Fatal(err)
	}
	d, _ = svc.GetTicket(ctx, inbound(mb, "Off again", ""), false)
	if d.Ticket.AssigneeID != nil {
		t.Fatal("assigned with sharing off")
	}

	// The group's team (SOC) covers tickets in its group.
	t3 := inbound(other, "Phishing", "")
	if len(notes(meera, "ticket_new")) != 0 {
		t.Fatal("SOC told before the ticket is in its group")
	}
	gid := g.ID
	if _, err := svc.UpdateTicket(actx, t3, TicketPatch{GroupID: &gid}); err != nil {
		t.Fatal(err)
	}
	inbound(other, "Re: Phishing", fmt.Sprintf("<t%d@c.io>", n))
	if len(notes(meera, "ticket_reply")) != 1 {
		t.Fatal("group team not told of the reply")
	}

	// Filters: by team, and "my teams".
	list := func(f ListFilter, uid int64) []int64 {
		f.View = "all"
		res, err := svc.ListTickets(access.WithUser(ctx, uid), f)
		if err != nil {
			t.Fatal(err)
		}
		var out []int64
		for _, x := range res.Items {
			out = append(out, x.ID)
		}
		return out
	}
	if got := list(ListFilter{Teams: []int64{soc.ID}}, asha); !slices.Equal(got, []int64{t3}) {
		t.Fatalf("team filter: %v", got)
	}
	if got := list(ListFilter{Teams: []int64{-1}}, meera); !slices.Equal(got, []int64{t3}) {
		t.Fatalf("my teams (meera): %v", got)
	}
	if got := list(ListFilter{Teams: []int64{-1}}, asha); slices.Contains(got, t3) || !slices.Contains(got, t1) {
		t.Fatalf("my teams (asha): %v", got)
	}
	teams, _ := svc.Teams(ctx)
	if len(teams) != 2 || teams[0].Name != "L1" || teams[0].Available != 2 || teams[0].OpenTickets == 0 || teams[1].OpenTickets != 1 {
		t.Fatalf("team counts: %+v", teams)
	}

	// Preferences: email only hides it in-app; both off stores nothing.
	pool.Exec(ctx, `UPDATE users SET notify_prefs='{"ticket_new":{"app":false,"email":true},"ticket_reply":{"app":false,"email":false}}' WHERE id=$1`, ravi)
	inbound(mb, "Prefs", "")
	var inApp bool
	var state string
	pool.QueryRow(ctx, `SELECT in_app, email_state FROM notifications WHERE user_id=$1 AND kind='ticket_new' ORDER BY id DESC LIMIT 1`, ravi).Scan(&inApp, &state)
	if inApp || state != "" {
		t.Fatalf("email-only: in_app=%v state=%q", inApp, state)
	}
	pool.QueryRow(ctx, `SELECT in_app, email_state FROM notifications WHERE user_id=$1 AND kind='ticket_new' ORDER BY id DESC LIMIT 1`, asha).Scan(&inApp, &state)
	if !inApp || state != "skipped" {
		t.Fatalf("default ticket_new: in_app=%v state=%q", inApp, state)
	}
	k := len(notes(ravi, "ticket_reply"))
	inbound(mb, "Re: Login broken", "<t3@c.io>") // ravi owns t1
	if len(notes(ravi, "ticket_reply")) != k {
		t.Fatal("reply stored although both channels are off")
	}
	if p := notify.FillPrefs(notify.Events, map[string]map[string]bool{"mention": {"email": false}}); !p["mention"].App || p["mention"].Email || !p["assigned"].Email {
		t.Fatalf("fill prefs: %+v", p)
	}

	// Mentions in a note: people who can see the ticket, not the author.
	scoped := person("scoped@acme.io", "agent", "{tickets}")
	pool.Exec(ctx, `UPDATE users SET scoped='{tickets}' WHERE id=$1`, scoped)
	pool.Exec(ctx, `INSERT INTO user_access (user_id, module, ref_id) VALUES ($1, 'tickets', $2)`, scoped, *other.ProjectID)
	body := fmt.Sprintf("Please check [[user:%d|meera]] [[user:%d|vic]] [[user:%d|scoped]] [[user:%d|asha]] [[user:%d|bo]]", meera, viewer, scoped, asha, boardsOnly)
	if _, err := svc.AddNote(actx, t1, body); err != nil {
		t.Fatal(err)
	}
	if len(notes(meera, "mention")) != 1 || len(notes(viewer, "mention")) != 1 {
		t.Fatal("mentioned people not told")
	}
	if len(notes(scoped, "mention")) != 0 || len(notes(asha, "mention")) != 0 || len(notes(boardsOnly, "mention")) != 0 {
		t.Fatal("mention reached someone who cannot see it, or the author")
	}
	if got := notes(meera, "mention")[0]; !strings.Contains(got, "@meera") || strings.Contains(got, "[[user:") {
		t.Fatalf("mention text: %s", got)
	}

	// Deleting a team turns off rules that share tickets through it.
	if err := svc.DeleteTeam(ctx, l1.ID); err != nil {
		t.Fatal(err)
	}
	var on bool
	pool.QueryRow(ctx, `SELECT enabled FROM automation_rules WHERE name='Share L1'`).Scan(&on)
	if on {
		t.Fatal("rule using a deleted team still on")
	}
}
