package helpdesk

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestSLAPolicies(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_sla")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	ist, _ := time.LoadLocation("Asia/Kolkata")
	clock := time.Date(2026, 12, 7, 17, 30, 0, 0, ist) // Monday 17:30
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock },
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { return nil }}
	pw := "pw"
	mb, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", Password: &pw})
	pool.Exec(ctx, `UPDATE mailboxes SET created_at = $2 WHERE id=$1`, mb.ID, clock.Add(-72*time.Hour))
	mb, _ = svc.Mailbox(ctx, mb.ID)
	other, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "other@acme.io", Password: &pw})
	pool.Exec(ctx, `UPDATE mailboxes SET created_at = $2 WHERE id=$1`, other.ID, clock.Add(-72*time.Hour))
	other, _ = svc.Mailbox(ctx, other.ID)
	var agent, boss, boss2 int64
	for _, x := range []struct {
		email string
		id    *int64
	}{{"agent@acme.io", &agent}, {"boss@acme.io", &boss}, {"boss2@acme.io", &boss2}} {
		pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, modules) VALUES ($1,'x',$1,'{tickets}') RETURNING id`, x.email).Scan(x.id)
	}

	// Office hours and a policy for this mailbox's project.
	cal := Calendar{Name: "Office", TimeZone: "Asia/Kolkata"}
	for d := time.Monday; d <= time.Friday; d++ {
		cal.Week[d] = DaySpan{Open: true, Start: 9 * 60, End: 18 * 60}
	}
	office, err := svc.SaveCalendar(ctx, 0, cal)
	if err != nil {
		t.Fatal(err)
	}
	tg := func(first, next, resolve int) Target {
		return Target{First: first, Next: next, Resolve: resolve, Business: true}
	}
	targets := map[string]Target{"urgent": tg(15, 15, 120), "high": tg(30, 30, 240), "normal": tg(60, 30, 480), "low": tg(240, 240, 2400)}
	esc := Escalations{Response: []Escalation{{After: 0, Users: []int64{boss}}}, Resolution: []Escalation{{After: 0, Users: []int64{boss}}, {After: 60, Users: []int64{boss2}}}}
	acme, err := svc.CreatePolicy(ctx, PolicyInput{Name: sptr("Acme office hours"), CalendarID: &office.ID, ProjectIDs: &[]int64{*mb.ProjectID},
		Targets: &targets, RemindBefore: ptr(15), Escalations: &esc})
	if err != nil {
		t.Fatal(err)
	}

	msgN := 0
	inbound := func(m *Mailbox, at time.Time, subject, inReplyTo string) {
		msgN++
		raw := fmt.Sprintf("From: Ravi <ravi@customer.io>\r\nTo: %s\r\nSubject: %s\r\nMessage-ID: <m%d@customer.io>\r\n", m.Email, subject, msgN)
		if inReplyTo != "" {
			raw += "In-Reply-To: " + inReplyTo + "\r\n"
		}
		raw += "Date: " + at.Format(time.RFC1123Z) + "\r\n\r\nhello\r\n"
		if _, err := svc.Ingest(ctx, m, int64(msgN), []byte(raw), IngestOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	ticketOf := func(subject string) Ticket {
		var id int64
		pool.QueryRow(ctx, `SELECT id FROM tickets WHERE subject=$1`, subject).Scan(&id)
		d, err := svc.GetTicket(ctx, id, false)
		if err != nil {
			t.Fatal(err)
		}
		return d.Ticket
	}
	same := func(label string, got *time.Time, want time.Time) {
		t.Helper()
		if got == nil || !got.Equal(want) {
			t.Fatalf("%s: got %v, want %v", label, got, want.In(ist))
		}
	}
	day := func(d, h, m int) time.Time { return time.Date(2026, 12, d, h, m, 0, 0, ist) }

	// A new ticket at Monday 17:30: first response in 60 business minutes
	// (30 today + 30 on Tuesday), resolution in 8 business hours.
	inbound(mb, clock, "Printer down", "")
	tk := ticketOf("Printer down")
	if tk.SLAPolicyName != "Acme office hours" || !tk.FirstResponse || tk.SLAPaused {
		t.Fatalf("policy: %+v", tk)
	}
	same("first response", tk.SLADueAt, day(8, 9, 30))
	same("resolution", tk.ResolutionDue, day(8, 16, 30))

	// Priority change re-times both clocks from the same start.
	svc.UpdateTicket(ctx, tk.ID, TicketPatch{Priority: ptr("urgent")})
	tk = ticketOf("Printer down")
	same("urgent response", tk.SLADueAt, day(7, 17, 45))
	same("urgent resolution", tk.ResolutionDue, day(8, 10, 30)) // 30 min Monday + 90 Tuesday
	svc.UpdateTicket(ctx, tk.ID, TicketPatch{Priority: ptr("normal"), AssigneeID: &agent})

	// 17:31: the reminder (15 min before) goes to the assignee, once.
	clock = day(8, 9, 16)
	if n, err := svc.SLAAlerts(ctx); err != nil || n != 1 {
		t.Fatalf("reminder: %d %v", n, err)
	}
	if n, _ := svc.SLAAlerts(ctx); n != 0 {
		t.Fatalf("reminder sent twice: %d", n)
	}
	var body string
	pool.QueryRow(ctx, `SELECT body FROM notifications WHERE user_id=$1 AND kind='sla_reminder'`, agent).Scan(&body)
	if !strings.Contains(body, "First response due in 14 min") {
		t.Fatalf("reminder text: %q", body)
	}

	// Reply at Tuesday 09:20: in time; Waiting on them pauses both clocks.
	clock = day(8, 9, 20)
	if _, err := svc.Reply(ctx, tk.ID, ReplyInput{Body: "Looking into it"}); err != nil {
		t.Fatal(err)
	}
	tk = ticketOf("Printer down")
	if tk.SLADueAt != nil || tk.ResolutionDue != nil || !tk.SLAPaused || tk.FirstResponse || tk.ResponseBreached || tk.FirstRespondedAt == nil {
		t.Fatalf("after reply: %+v", tk)
	}

	// They answer at Tuesday 11:00: resume. Paused 09:20–11:00 = 100 working
	// minutes, added back; next response due in 30.
	clock = day(8, 11, 0)
	var mid string
	pool.QueryRow(ctx, `SELECT message_id FROM messages WHERE ticket_id=$1 AND direction='out'`, tk.ID).Scan(&mid)
	inbound(mb, clock, "Re: Printer down", mid)
	tk = ticketOf("Printer down")
	if tk.SLAPaused || tk.Status != "open" {
		t.Fatalf("resume: %+v", tk)
	}
	same("next response", tk.SLADueAt, day(8, 11, 30))
	same("resolution after pause", tk.ResolutionDue, day(8, 18, 0).Add(10*time.Minute).Add(15*time.Hour)) // 16:30 + 100 min → Wed 09:10
	// (16:30 + 100 business minutes: 90 left Tuesday, 10 on Wednesday.)

	// 11:31: response overdue → breach + level-1 escalation to boss and the assignee.
	clock = day(8, 11, 31)
	if n, _ := svc.SLAAlerts(ctx); n != 2 {
		t.Fatalf("response escalation: %d", n)
	}
	tk = ticketOf("Printer down")
	if !tk.ResponseBreached {
		t.Fatal("response breach not marked")
	}
	pool.QueryRow(ctx, `SELECT body FROM notifications WHERE user_id=$1 AND kind='sla_breach' ORDER BY id DESC LIMIT 1`, boss).Scan(&body)
	if !strings.Contains(body, "Next response overdue by 1 min (escalation level 1)") {
		t.Fatalf("escalation text: %q", body)
	}

	// Resolution: level 1 at the due time, level 2 an hour later.
	clock = day(9, 9, 10)
	if n, _ := svc.SLAAlerts(ctx); n != 2 {
		t.Fatalf("resolution level 1: %d", n)
	}
	clock = day(9, 10, 15)
	if n, _ := svc.SLAAlerts(ctx); n != 1 {
		t.Fatalf("resolution level 2: %d", n)
	}
	var n2 int
	pool.QueryRow(ctx, `SELECT count(*) FROM notifications WHERE user_id=$1 AND body LIKE '%level 2%'`, boss2).Scan(&n2)
	if n2 != 1 {
		t.Fatal("level 2 not sent to boss2")
	}
	// Resolving late marks the breach and stops the clocks.
	svc.UpdateTicket(ctx, tk.ID, TicketPatch{Status: ptr("resolved")})
	tk = ticketOf("Printer down")
	if !tk.ResolutionBreached || tk.SLADueAt != nil || tk.ResolutionDue != nil {
		t.Fatalf("resolved late: %+v", tk)
	}

	// Other projects fall to the default policy (24×7, normal: 24 h / 72 h).
	clock = day(9, 12, 0)
	inbound(other, clock, "Other project", "")
	ot := ticketOf("Other project")
	if ot.SLAPolicyName != "Default SLA" {
		t.Fatalf("default policy: %s", ot.SLAPolicyName)
	}
	same("default response", ot.SLADueAt, clock.Add(24*time.Hour))
	same("default resolution", ot.ResolutionDue, clock.Add(72*time.Hour))

	// A policy for incidents (ordered first) takes over when Type is set.
	var typeID int64
	pool.QueryRow(ctx, `SELECT id FROM ticket_fields WHERE system_key='type'`).Scan(&typeID)
	clockTargets := map[string]Target{"urgent": {First: 10, Next: 10, Resolve: 60}, "high": {First: 10, Next: 10, Resolve: 60}, "normal": {First: 10, Next: 10, Resolve: 60}, "low": {First: 10, Next: 10, Resolve: 60}}
	inc, err := svc.CreatePolicy(ctx, PolicyInput{Name: sptr("Incidents"), TypeIDs: &[]string{"incident"}, Targets: &clockTargets})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.MovePolicy(ctx, inc.ID, -1); err != nil {
		t.Fatal(err)
	}
	svc.UpdateTicket(ctx, ot.ID, TicketPatch{Fields: map[string]json.RawMessage{itoa(typeID): raw("incident")}})
	ot = ticketOf("Other project")
	if ot.SLAPolicyName != "Incidents" {
		t.Fatalf("type policy: %s", ot.SLAPolicyName)
	}
	same("incident response (clock time)", ot.SLADueAt, clock.Add(10*time.Minute))
	// Editing the policy re-times open tickets at once.
	clockTargets["normal"] = Target{First: 20, Next: 20, Resolve: 60}
	if _, err := svc.UpdatePolicy(ctx, inc.ID, PolicyInput{Targets: &clockTargets}); err != nil {
		t.Fatal(err)
	}
	same("after policy edit", ticketOf("Other project").SLADueAt, clock.Add(20*time.Minute))
	// Turning it off hands the ticket back to the default.
	svc.UpdatePolicy(ctx, inc.ID, PolicyInput{Active: ptr(false)})
	if p := ticketOf("Other project").SLAPolicyName; p != "Default SLA" {
		t.Fatalf("inactive policy still applies: %s", p)
	}
	// Views and filters (they use the database clock): resolution overdue counts as overdue.
	pool.Exec(ctx, `UPDATE tickets SET resolution_due = now() - interval '1 hour', sla_due_at = now() + interval '1 hour' WHERE id=$1`, ot.ID)
	if c, _ := svc.Counts(ctx); c["overdue"] != 1 {
		t.Fatalf("overdue count: %v", c["overdue"])
	}
	// The nav badge: inbox tickets that are mine or nobody's; red when one is late.
	pool.Exec(ctx, `UPDATE tickets SET automated=false, assignee_id=NULL WHERE id=$1`, ot.ID)
	if c, _ := svc.Counts(ctx); c["attention"] < 1 || c["attention_overdue"] != 1 {
		t.Fatalf("attention %d, overdue %d", c["attention"], c["attention_overdue"])
	}
	for due, want := range map[string]int{"resolution_overdue": 1, "response_overdue": 0, "overdue": 1, "breached": 1} {
		if n, _ := svc.CountTickets(ctx, ListFilter{View: "all", Due: due}); n != want {
			t.Fatalf("due=%s: %d, want %d", due, n, want)
		}
	}

	// Validation and guards.
	bad := []PolicyInput{
		{Name: sptr("No conditions"), Targets: &targets},
		{Name: sptr("Missing low"), ProjectIDs: &[]int64{*mb.ProjectID}, Targets: &map[string]Target{"urgent": tg(1, 1, 1), "high": tg(1, 1, 1), "normal": tg(1, 1, 1)}},
		{Name: sptr("Negative"), ProjectIDs: &[]int64{*mb.ProjectID}, Targets: &map[string]Target{"urgent": tg(-1, 1, 1), "high": tg(1, 1, 1), "normal": tg(1, 1, 1), "low": tg(1, 1, 1)}},
		{Name: sptr("Esc order"), ProjectIDs: &[]int64{*mb.ProjectID}, Targets: &targets, Escalations: &Escalations{Resolution: []Escalation{{After: 60, Users: []int64{boss}}, {After: 30, Users: []int64{boss}}}}},
		{Name: sptr("Esc nobody"), ProjectIDs: &[]int64{*mb.ProjectID}, Targets: &targets, Escalations: &Escalations{Response: []Escalation{{After: 0}}}},
		{Name: sptr("Ghost project"), ProjectIDs: &[]int64{999999}, Targets: &targets},
		{Name: sptr("acme OFFICE hours"), ProjectIDs: &[]int64{*mb.ProjectID}, Targets: &targets},
	}
	for _, in := range bad {
		if _, err := svc.CreatePolicy(ctx, in); err == nil {
			t.Fatalf("accepted %s", *in.Name)
		}
	}
	ps, _ := svc.Policies(ctx)
	def := ps[len(ps)-1]
	if !def.IsDefault {
		t.Fatal("default not last")
	}
	if err := svc.DeletePolicy(ctx, def.ID); err == nil {
		t.Fatal("deleted the default policy")
	}
	if _, err := svc.UpdatePolicy(ctx, def.ID, PolicyInput{Active: ptr(false)}); err == nil {
		t.Fatal("turned the default off")
	}
	if err := svc.DeleteCalendar(ctx, office.ID); err == nil || !strings.Contains(err.Error(), "use these hours") {
		t.Fatalf("deleted a calendar in use: %v", err)
	}
	if err := svc.DeletePolicy(ctx, acme.ID); err != nil {
		t.Fatal(err)
	}
	if err := svc.DeleteCalendar(ctx, office.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SaveCalendar(ctx, 999999, cal); !errors.Is(err, httpx.ErrNotFound) {
		t.Fatalf("update missing calendar: %v", err)
	}
}
