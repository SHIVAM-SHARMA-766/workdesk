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

func TestRuleValidation(t *testing.T) {
	ok := []Action{{Type: "add_tag", Value: "1"}}
	cases := []struct {
		name string
		r    Rule
		good bool
	}{
		{"email default", Rule{Name: "a", Conditions: []Condition{{Field: "from", Op: "contains", Value: "x"}}, Actions: ok}, true},
		{"update needs events", Rule{Name: "a", Trigger: "update", Actions: ok}, false},
		{"update no conditions", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "status", To: "resolved"}}, Actions: ok}, true},
		{"update bad event", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "deleted"}}, Actions: ok}, false},
		{"update no time conds", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "status"}}, Conditions: []Condition{{Field: "created_hours", Op: "gt", Value: "2"}}, Actions: ok}, false},
		{"update ticket cond", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "status"}}, Conditions: []Condition{{Field: "priority", Op: "is", Value: "high,urgent"}}, Actions: ok}, true},
		{"update bad status", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "status"}}, Conditions: []Condition{{Field: "status", Op: "is", Value: "gone"}}, Actions: ok}, false},
		{"time needs time cond", Rule{Name: "a", Trigger: "time", Conditions: []Condition{{Field: "status", Op: "is", Value: "pending"}}, Actions: ok}, false},
		{"time ok", Rule{Name: "a", Trigger: "time", Conditions: []Condition{{Field: "status", Op: "is", Value: "pending"}, {Field: "status_hours", Op: "gt", Value: "48"}}, Actions: ok}, true},
		{"time bad hours", Rule{Name: "a", Trigger: "time", Conditions: []Condition{{Field: "status_hours", Op: "gt", Value: "0"}}, Actions: ok}, false},
		{"email field on ticket rule", Rule{Name: "a", Trigger: "time", Conditions: []Condition{{Field: "status_hours", Op: "gt", Value: "1"}, {Field: "body", Op: "contains", Value: "x"}}, Actions: ok}, false},
		{"notify ok", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "status"}}, Actions: []Action{{Type: "notify", Value: "assignee,team,3", Text: "Look at {{ticket.subject}}"}}}, true},
		{"notify nobody", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "status"}}, Actions: []Action{{Type: "notify", Value: "everyone"}}}, false},
		{"note bad placeholder", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "status"}}, Actions: []Action{{Type: "add_note", Text: "hi {{agent.name}}"}}}, false},
		{"email needs body", Rule{Name: "a", Trigger: "time", Conditions: []Condition{{Field: "created_hours", Op: "gt", Value: "1"}}, Actions: []Action{{Type: "email_requester", Value: "Hi"}}}, false},
		{"rules cannot assign me", Rule{Name: "a", Trigger: "update", Events: []Event{{Type: "status"}}, Actions: []Action{{Type: "assign", Value: "me"}}}, false},
	}
	for _, c := range cases {
		if err := c.r.validate(); (err == nil) != c.good {
			t.Errorf("%s: err=%v", c.name, err)
		}
	}
	for _, bad := range []ScenarioInput{
		{Name: "", Actions: []Action{{Type: "set_status", Value: "resolved"}}},
		{Name: "x"},
		{Name: "x", Actions: []Action{{Type: "email_requester", Value: "a", Text: "b"}}},
		{Name: "x", Actions: []Action{{Type: "set_status", Value: "resolved"}, {Type: "set_status", Value: "closed"}}},
		{Name: "x", Actions: []Action{{Type: "assign", Value: "me"}, {Type: "unassign"}}},
	} {
		if err := bad.validate(); err == nil {
			t.Errorf("scenario accepted: %+v", bad)
		}
	}
}

func TestTicketConditions(t *testing.T) {
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	p, g := int64(3), int64(9)
	in := now.Add(-30 * time.Hour)
	due := now.Add(-2 * time.Hour)
	f := &ticketFacts{status: "pending", priority: "urgent", subject: "vpn down", requester: "asha <asha@vip.io>", project: &p, group: &g,
		fields: map[string]any{"5": "c2", "6": true, "7": []any{"x", "y"}}, tags: []int64{4}, teams: []int64{2},
		created: now.Add(-72 * time.Hour), statusChanged: now.Add(-50 * time.Hour), lastIn: &in, resolutionDue: &due}
	yes := []Condition{
		{Field: "status", Op: "is", Value: "open,pending"}, {Field: "priority", Op: "is_not", Value: "low"},
		{Field: "project", Op: "is", Value: "3"}, {Field: "group", Op: "is_not", Value: "0"}, {Field: "assignee", Op: "is", Value: "0"},
		{Field: "team", Op: "is", Value: "1,2"}, {Field: "tag", Op: "is", Value: "4"}, {Field: "field", Op: "is", Value: "5=c2"},
		{Field: "field", Op: "is", Value: "6=yes"}, {Field: "field", Op: "is", Value: "7=y"}, {Field: "field", Op: "is", Value: "8=no"},
		{Field: "requester", Op: "ends_with", Value: "@vip.io"}, {Field: "subject", Op: "contains", Value: "VPN"},
		{Field: "status_hours", Op: "gt", Value: "48"}, {Field: "created_hours", Op: "lt", Value: "73"},
		{Field: "customer_reply_hours", Op: "gt", Value: "24"}, {Field: "resolution_overdue_hours", Op: "gt", Value: "1.5"},
	}
	no := []Condition{
		{Field: "status", Op: "is", Value: "open"}, {Field: "team", Op: "is_not", Value: "2"}, {Field: "tag", Op: "is", Value: "1"},
		{Field: "field", Op: "is", Value: "5=c1"}, {Field: "status_hours", Op: "lt", Value: "48"},
		{Field: "agent_reply_hours", Op: "gt", Value: "1"},        // never replied: does not apply
		{Field: "agent_reply_hours", Op: "lt", Value: "1000"},     // nor this way
		{Field: "resolution_due_hours", Op: "lt", Value: "5"},     // already overdue
		{Field: "response_overdue_hours", Op: "gt", Value: "0.5"}, // no response due
	}
	for _, c := range yes {
		if !c.matchTicket(f, now) {
			t.Errorf("should match: %+v", c)
		}
	}
	for _, c := range no {
		if c.matchTicket(f, now) {
			t.Errorf("should not match: %+v", c)
		}
	}
	r := Rule{Enabled: true, MatchAny: true, Conditions: []Condition{no[0], yes[0]}}
	if !r.matchesTicket(f, now) {
		t.Error("any")
	}
	r.MatchAny = false
	if r.matchesTicket(f, now) {
		t.Error("all")
	}
}

func TestUpdateAndTimeRules(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_automation")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)
	var sent []string
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock },
		SMTP: func(_ context.Context, _ *Mailbox, _, _ string, rcpts []string, msg []byte) error {
			sent = append(sent, strings.Join(rcpts, ",")+"|"+string(msg))
			return nil
		}}
	pw := "pw"
	mb, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", Password: &pw})
	ackOff := false // only the rule's own email is counted below
	if err := svc.UpdateNotice(ctx, "ack", NoticeInput{Enabled: &ackOff}); err != nil {
		t.Fatal(err)
	}
	person := func(email, role string) int64 {
		var id int64
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules) VALUES ($1,'x',$2,$3,'{tickets}') RETURNING id`,
			email, strings.Split(email, "@")[0], role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	admin := person("ada@acme.io", "admin")
	asha := person("asha@acme.io", "agent")
	tag := func(name string) int64 {
		var id int64
		if err := pool.QueryRow(ctx, `INSERT INTO tags (name) VALUES ($1) RETURNING id`, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	vip, done, chased := tag("vip"), tag("done"), tag("chased")
	save := func(r Rule) Rule {
		t.Helper()
		r.Enabled = true
		if err := r.validate(); err != nil {
			t.Fatal(err)
		}
		if r.Conditions == nil {
			r.Conditions = []Condition{}
		}
		if r.Events == nil {
			r.Events = []Event{}
		}
		if err := pool.QueryRow(ctx, `INSERT INTO automation_rules (name, enabled, position, conditions, actions, stop, match_any, trigger, events, performer)
			VALUES ($1, true, $2, $3, $4, $5, false, $6, $7, $8) RETURNING id`, r.Name, r.Position, r.Conditions, r.Actions, r.Stop, r.Trigger, r.Events, r.Performer).Scan(&r.ID); err != nil {
			t.Fatal(err)
		}
		return r
	}
	n := 0
	inbound := func(subject, inReplyTo string) int64 {
		n++
		raw := fmt.Sprintf("From: Cust <cust@c.io>\r\nTo: support@acme.io\r\nSubject: %s\r\nMessage-ID: <a%d@c.io>\r\nDate: %s\r\n", subject, n, clock.Format(time.RFC1123Z))
		if inReplyTo != "" {
			raw += "In-Reply-To: " + inReplyTo + "\r\n"
		}
		res, err := svc.Ingest(ctx, mb, int64(n), []byte(raw+"\r\nhi\r\n"), IngestOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return res.TicketID
	}
	hasTag := func(id, tag int64) bool {
		var ok bool
		pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM entity_tags WHERE entity_type='ticket' AND entity_id=$1 AND tag_id=$2)`, id, tag).Scan(&ok)
		return ok
	}
	count := func(q string, args ...any) int {
		var c int
		if err := pool.QueryRow(ctx, q, args...).Scan(&c); err != nil {
			t.Fatal(err)
		}
		return c
	}
	agent := access.WithUser(ctx, asha)
	str := func(s string) *string { return &s }

	// Update rule: an agent resolving tags it "done" and leaves a note;
	// a second rule reacting to status changes must not be set off by the
	// first rule's own change (no loops), and customer-only rules stay quiet.
	save(Rule{Name: "On resolve", Position: 1, Trigger: "update", Performer: "agent", Events: []Event{{Type: "status", To: "resolved"}},
		Actions: []Action{{Type: "add_tag", Value: fmt.Sprint(done)}, {Type: "add_note", Text: "Resolved: {{ticket.subject}}"}, {Type: "set_priority", Value: "low"}}})
	save(Rule{Name: "Priority watch", Position: 2, Trigger: "update", Events: []Event{{Type: "priority", To: "low"}},
		Actions: []Action{{Type: "add_tag", Value: fmt.Sprint(vip)}}})
	save(Rule{Name: "Customer only", Position: 3, Trigger: "update", Performer: "customer", Events: []Event{{Type: "status"}},
		Actions: []Action{{Type: "add_tag", Value: fmt.Sprint(chased)}}})
	t1 := inbound("Printer jam", "")
	if _, err := svc.UpdateTicket(agent, t1, TicketPatch{Status: str("resolved")}); err != nil {
		t.Fatal(err)
	}
	if !hasTag(t1, done) || hasTag(t1, vip) || hasTag(t1, chased) {
		t.Fatalf("tags after resolve: done=%v vip=%v chased=%v", hasTag(t1, done), hasTag(t1, vip), hasTag(t1, chased))
	}
	if count(`SELECT count(*) FROM messages WHERE ticket_id=$1 AND direction='note' AND text_body='Resolved: Printer jam' AND from_name='Automation · On resolve'`, t1) != 1 {
		t.Fatal("rule note")
	}
	// A person setting low priority does set off "Priority watch".
	t2 := inbound("Second", "")
	if _, err := svc.UpdateTicket(agent, t2, TicketPatch{Priority: str("low")}); err != nil {
		t.Fatal(err)
	}
	if !hasTag(t2, vip) {
		t.Fatal("priority event")
	}

	// Customer reply: reopens the resolved ticket; the customer rule fires
	// (status changed by the customer), and a notify rule tells the assignee.
	if _, err := pool.Exec(ctx, `UPDATE tickets SET assignee_id=$2 WHERE id=$1`, t1, asha); err != nil {
		t.Fatal(err)
	}
	save(Rule{Name: "Tell owner", Position: 4, Trigger: "update", Events: []Event{{Type: "customer_replied"}},
		Conditions: []Condition{{Field: "assignee", Op: "is_not", Value: "0"}},
		Actions:    []Action{{Type: "notify", Value: "assignee", Text: "{{requester.first_name}} wrote back on #{{ticket.id}}"}}})
	inbound("Re: Printer jam", "<a1@c.io>")
	if !hasTag(t1, chased) {
		t.Fatal("customer status event")
	}
	if count(`SELECT count(*) FROM notifications WHERE user_id=$1 AND kind='automation' AND body=$2`, asha, fmt.Sprintf("Cust wrote back on #%d", t1)) != 1 {
		t.Fatal("notify assignee")
	}
	var hits int
	pool.QueryRow(ctx, `SELECT hits FROM automation_rules WHERE name='Tell owner'`).Scan(&hits)
	if hits != 1 {
		t.Fatalf("hits %d", hits)
	}

	// Time rule: pending for 48 h emails the customer once, then waits until
	// the ticket stops matching before it may act again.
	chase := save(Rule{Name: "Chase", Trigger: "time",
		Conditions: []Condition{{Field: "status", Op: "is", Value: "pending"}, {Field: "status_hours", Op: "gt", Value: "48"}},
		Actions: []Action{{Type: "email_requester", Value: "Any news on #{{ticket.id}}?", Text: "Hi {{requester.first_name}}, still need help?"},
			{Type: "add_tag", Value: fmt.Sprint(chased)}}})
	t3 := inbound("Waiting", "")
	if _, err := svc.UpdateTicket(agent, t3, TicketPatch{Status: str("pending")}); err != nil {
		t.Fatal(err)
	}
	if n, _, err := svc.PreviewTicketRule(ctx, chase); err != nil || n != 0 {
		t.Fatalf("preview before: %d %v", n, err)
	}
	if acted, err := svc.RunTimeRules(ctx); err != nil || acted != 0 {
		t.Fatalf("too early: %d %v", acted, err)
	}
	age := func() {
		if _, err := pool.Exec(ctx, `UPDATE tickets SET status_changed_at=$2 WHERE id=$1`, t3, clock.Add(-72*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	age()
	if n, _, err := svc.PreviewTicketRule(ctx, chase); err != nil || n != 1 {
		t.Fatalf("preview: %d %v", n, err)
	}
	if acted, err := svc.RunTimeRules(ctx); err != nil || acted != 1 {
		t.Fatalf("acted %d %v", acted, err)
	}
	if acted, _ := svc.RunTimeRules(ctx); acted != 0 {
		t.Fatal("acted twice on the same ticket")
	}
	if !hasTag(t3, chased) {
		t.Fatal("time rule tag")
	}
	if sentN, err := svc.SendNotices(ctx); err != nil || sentN != 1 {
		t.Fatalf("rule email sent %d %v", sentN, err)
	}
	if last := sent[len(sent)-1]; !strings.HasPrefix(last, "cust@c.io|") || !strings.Contains(last, fmt.Sprintf("Any news on #%d?", t3)) || !strings.Contains(last, "Hi Cust, still need help?") {
		t.Fatalf("email: %.300s", last)
	}
	if count(`SELECT count(*) FROM messages WHERE ticket_id=$1 AND kind='notice'`, t3) != 1 {
		t.Fatal("rule email stored on the ticket")
	}
	// The customer answers (ticket reopens: no longer matches, rule re-arms);
	// pending again and old enough, it acts again.
	inbound("Re: Waiting", fmt.Sprintf("<a%d@c.io>", n))
	if acted, _ := svc.RunTimeRules(ctx); acted != 0 {
		t.Fatal("acted on an open ticket")
	}
	if count(`SELECT count(*) FROM automation_runs WHERE rule_id=$1`, chase.ID) != 0 {
		t.Fatal("not re-armed")
	}
	if _, err := svc.UpdateTicket(agent, t3, TicketPatch{Status: str("pending")}); err != nil {
		t.Fatal(err)
	}
	age()
	if acted, _ := svc.RunTimeRules(ctx); acted != 1 {
		t.Fatal("did not act again after re-arming")
	}
	// Spam is skipped for the email; deleting the rule drops a queued email.
	if _, err := pool.Exec(ctx, `DELETE FROM automation_rules WHERE id=$1`, chase.ID); err != nil {
		t.Fatal(err)
	}
	before := len(sent)
	svc.SendNotices(ctx)
	if len(sent) != before || count(`SELECT count(*) FROM customer_notices WHERE ticket_id=$1 AND state='skipped' AND note='rule deleted'`, t3) != 1 {
		t.Fatal("email of a deleted rule")
	}

	// Scenarios: shared ones need an admin; a personal one runs as its owner.
	adm := access.WithUser(ctx, admin)
	if _, err := svc.SaveScenario(agent, 0, ScenarioInput{Name: "Close dup", Shared: true, Actions: []Action{{Type: "set_status", Value: "closed"}}}); err == nil {
		t.Fatal("agent made a shared scenario")
	}
	shared, err := svc.SaveScenario(adm, 0, ScenarioInput{Name: "Escalate", Shared: true, Actions: []Action{
		{Type: "set_priority", Value: "urgent"}, {Type: "assign", Value: "me"}, {Type: "add_tag", Value: fmt.Sprint(vip)},
		{Type: "add_note", Text: "Escalated {{ticket.subject}}"}, {Type: "set_status", Value: "open"}}})
	if err != nil {
		t.Fatal(err)
	}
	mine, err := svc.SaveScenario(agent, 0, ScenarioInput{Name: "Mine", Actions: []Action{{Type: "set_status", Value: "pending"}}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SaveScenario(agent, shared.ID, ScenarioInput{Name: "Hijack", Shared: false, Actions: []Action{{Type: "set_status", Value: "closed"}}}); err == nil {
		t.Fatal("agent edited a shared scenario")
	}
	if list, _ := svc.Scenarios(adm); len(list) != 1 {
		t.Fatalf("admin sees others' personal scenarios: %d", len(list))
	}
	if list, _ := svc.Scenarios(agent); len(list) != 2 || !list[0].Shared || list[0].CanEdit || !list[1].Mine {
		t.Fatalf("agent list: %+v", list)
	}
	if _, err := svc.RunScenario(adm, t2, mine.ID); err == nil {
		t.Fatal("ran someone else's personal scenario")
	}
	t4 := inbound("Outage", "")
	tk, err := svc.RunScenario(agent, t4, shared.ID)
	if err != nil {
		t.Fatal(err)
	}
	if tk.Priority != "urgent" || tk.Status != "open" || tk.AssigneeID == nil || *tk.AssigneeID != asha || !hasTag(t4, vip) {
		t.Fatalf("scenario result: %+v", tk)
	}
	if count(`SELECT count(*) FROM messages WHERE ticket_id=$1 AND direction='note' AND author_id=$2 AND text_body='Escalated Outage'`, t4, asha) != 1 {
		t.Fatal("scenario note")
	}
	if count(`SELECT uses FROM scenarios WHERE id=$1`, shared.ID) != 1 {
		t.Fatal("uses")
	}
	if count(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND action='scenario_applied'`, t4) != 1 {
		t.Fatal("scenario in history")
	}
	res, err := svc.BulkScenario(agent, []int64{t1, t2, 999999}, mine.ID)
	if err != nil || res.Updated != 2 {
		t.Fatalf("bulk: %+v %v", res, err)
	}
	if err := svc.DeleteScenario(agent, shared.ID); err == nil {
		t.Fatal("agent deleted a shared scenario")
	}
	if err := svc.DeleteScenario(agent, mine.ID); err != nil {
		t.Fatal(err)
	}

}
