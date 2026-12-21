package helpdesk

import (
	"context"
	"crypto/rand"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Each address (mailbox or alias) sends its new tickets to a group, a
// priority, a person or team and tags; rules still have the last word.
func TestRouting(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_routing")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock },
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { return nil }}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	id := func(sql string, args ...any) int64 {
		t.Helper()
		var v int64
		must(pool.QueryRow(ctx, sql, args...).Scan(&v))
		return v
	}
	person := func(name, modules string) int64 {
		return id(`INSERT INTO users (email, password_hash, name, role, modules) VALUES ($1 || '@acme.io','x',$1,'agent',$2) RETURNING id`, name, modules)
	}
	asha, ravi, bo := person("asha", "{tickets}"), person("ravi", "{tickets}"), person("bo", "{boards}")
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", Password: &pw})
	must(err)
	other := id(`INSERT INTO ticket_projects (key, name) VALUES ('OTH', 'Other') RETURNING id`)
	group := func(name string, project int64) int64 {
		return id(`INSERT INTO ticket_groups (project_id, name) VALUES ($1, $2) RETURNING id`, project, name)
	}
	desk, bills, foreign := group("Desk", *mb.ProjectID), group("Bills", *mb.ProjectID), group("Far", other)
	web, vip := id(`INSERT INTO tags (name) VALUES ('web') RETURNING id`), id(`INSERT INTO tags (name) VALUES ('vip') RETURNING id`)
	nm := "Billing"
	team, err := svc.SaveTeam(ctx, 0, TeamInput{Name: &nm, Members: &[]int64{asha, ravi}})
	must(err)

	set := func(r Routing, aliases ...Alias) error {
		t.Helper()
		m, err := svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Routing: &r, Aliases: &aliases})
		if err == nil {
			mb = m
		}
		return err
	}
	for what, r := range map[string]Routing{
		"another client's group": {GroupID: &foreign},
		"unknown priority":       {Priority: "asap"},
		"someone without access": {Assign: fmt.Sprintf("u%d", bo)},
		"an unknown team":        {Assign: "t99999"},
		"a malformed agent":      {Assign: "x1"},
		"an unknown tag":         {TagIDs: []int64{99999}},
	} {
		if err := set(r); err == nil {
			t.Fatalf("accepted %s", what)
		}
		if err := set(Routing{}, Alias{Email: "bills@acme.io", Routing: r}); err == nil {
			t.Fatalf("accepted %s on an alias", what)
		}
	}
	must(set(Routing{GroupID: &desk, Priority: "high", Assign: fmt.Sprintf("u%d", asha), TagIDs: []int64{web, web}},
		Alias{Email: "bills@acme.io", Routing: Routing{GroupID: &bills, Priority: "normal", Assign: fmt.Sprintf("t%d", team.ID), TagIDs: []int64{vip}}},
		Alias{Email: "far@acme.io", ProjectID: &other, Routing: Routing{Assign: "none"}},
		Alias{Email: "same@acme.io"}))

	n := 0
	type got struct {
		group, assignee *int64
		priority, tags  string
	}
	mail := func(to, subject, extra string, age time.Duration) (int64, got) {
		t.Helper()
		n++
		clock = clock.Add(time.Minute)
		res, err := svc.Ingest(ctx, mb, int64(n), []byte(fmt.Sprintf("From: c%d@cust.io\r\nTo: %s\r\nSubject: %s\r\nMessage-ID: <r%d@cust.io>\r\n%sDate: %s\r\n\r\nHi",
			n, to, subject, n, extra, clock.Add(-age).Format(time.RFC1123Z))), IngestOptions{})
		must(err)
		var g got
		must(pool.QueryRow(ctx, `SELECT group_id, assignee_id, priority, coalesce((SELECT string_agg(g.name, ',' ORDER BY g.name) FROM entity_tags e JOIN tags g ON g.id = e.tag_id
			WHERE e.entity_type='ticket' AND e.entity_id=t.id), '') FROM tickets t WHERE id=$1`, res.TicketID).Scan(&g.group, &g.assignee, &g.priority, &g.tags))
		return res.TicketID, g
	}
	is := func(p *int64, v int64) bool { return (p == nil && v == 0) || (p != nil && *p == v) }
	want := func(what string, g got, group, who int64, priority, tags string) {
		t.Helper()
		if !is(g.group, group) || !is(g.assignee, who) || g.priority != priority || g.tags != tags {
			t.Fatalf("%s: group %v assignee %v %s %q", what, g.group, g.assignee, g.priority, g.tags)
		}
	}
	first, g := mail("support@acme.io", "Help", "", 0)
	want("mailbox", g, desk, asha, "high", "web")
	if c := id(`SELECT count(*) FROM notifications WHERE user_id=$1 AND kind='ticket_assigned' AND href=$2`, asha, fmt.Sprintf("/tickets/%d", first)); c != 1 {
		t.Fatalf("asha told %d times", c)
	}
	_, g = mail("bills@acme.io", "Bill", "", 0)
	want("alias", g, bills, asha, "normal", "vip,web")
	_, g = mail("bills@acme.io", "Bill", "", 0)
	want("alias, next in turn", g, bills, ravi, "normal", "vip,web")
	_, g = mail("far@acme.io", "Far", "", 0)
	want("alias of another client", g, 0, 0, "high", "web")
	_, g = mail("same@acme.io", "Same", "", 0)
	want("alias without its own routing", g, desk, asha, "high", "web")
	_, g = mail("support@acme.io", "News", "List-Unsubscribe: <mailto:x@y.io>\r\nPrecedence: bulk\r\n", 0)
	want("newsletter", g, desk, 0, "normal", "web")
	_, g = mail("support@acme.io", "Old", "", 5*24*time.Hour)
	want("imported history", g, desk, 0, "high", "web")

	// A rule decides otherwise.
	if _, err := pool.Exec(ctx, `INSERT INTO automation_rules (name, conditions, actions, enabled) VALUES ('VIP',
		'[{"field":"subject","op":"contains","value":"urgent"}]', $1::jsonb, true)`,
		fmt.Sprintf(`[{"type":"set_priority","value":"urgent"},{"type":"assign","value":"%d"}]`, ravi)); err != nil {
		t.Fatal(err)
	}
	_, g = mail("support@acme.io", "urgent thing", "", 0)
	want("a rule on top", g, desk, ravi, "urgent", "web")

	// Away: left for the team, not parked on them. Things removed later are skipped.
	if _, err := pool.Exec(ctx, `UPDATE users SET away=true WHERE id=$1`, asha); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM ticket_groups WHERE id=$1`, desk); err != nil {
		t.Fatal(err)
	}
	_, g = mail("support@acme.io", "Hello", "", 0)
	want("away, group gone", g, 0, 0, "high", "web")

	// An agent's own new ticket goes to the address's group unless they chose.
	in := LogInput{MailboxID: mb.ID, RequesterEmail: "walk@cust.io", Source: "phone", Subject: "Call", Body: "x"}
	must(set(Routing{GroupID: &bills}))
	tid, err := svc.LogTicket(ctx, in)
	must(err)
	if v := id(`SELECT coalesce(group_id, 0) FROM tickets WHERE id=$1`, tid); v != bills {
		t.Fatalf("logged ticket in group %d", v)
	}
	in.ProjectID = mb.ProjectID
	tid, err = svc.LogTicket(ctx, in)
	must(err)
	if v := id(`SELECT coalesce(group_id, 0) FROM tickets WHERE id=$1`, tid); v != 0 {
		t.Fatalf("chosen client ignored: group %d", v)
	}

	// A new client drops the old client's group; other changes keep routing.
	m, err := svc.UpdateMailbox(ctx, mb.ID, MailboxInput{DisplayName: "S"})
	must(err)
	if !is(m.Routing.GroupID, bills) {
		t.Fatal("routing lost on an unrelated change")
	}
	m, err = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{ProjectID: &other})
	must(err)
	if m.Routing.GroupID != nil {
		t.Fatal("kept the old client's group")
	}
	if err := set(Routing{GroupID: &bills}); err == nil || !strings.Contains(err.Error(), "another client") {
		t.Fatalf("old client's group accepted: %v", err)
	}
}
