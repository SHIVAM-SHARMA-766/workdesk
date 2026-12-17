package helpdesk

import (
	"bytes"
	"context"
	"encoding/csv"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestReportFilter(t *testing.T) {
	q := url.Values{"from": {"2026-12-01"}, "to": {"2026-12-07"}, "tz": {"Asia/Kolkata"}, "priority": {"high"}, "status": {"spam"}}
	f, err := reportFilterFromValues(q)
	if err != nil {
		t.Fatal(err)
	}
	if f.Grain != "day" || f.TZ != "Asia/Kolkata" || f.From.Format(time.RFC3339) != "2026-12-01T00:00:00+05:30" || f.To.Format("2006-01-02") != "2026-12-08" {
		t.Fatalf("filter %+v", f)
	}
	if f.Statuses != nil || f.View != "all" || len(f.Priorities) != 1 {
		t.Fatalf("list filter %+v", f.ListFilter)
	}
	pf, pt := f.previous()
	if pf.Format("2006-01-02") != "2026-11-24" || !pt.Equal(f.From) {
		t.Fatalf("previous %v %v", pf, pt)
	}
	for _, bad := range []url.Values{{"from": {"2026-12-09"}, "to": {"2026-12-01"}}, {"from": {"2020-01-01"}, "to": {"2026-12-01"}}, {"from": {"12/01/2026"}}} {
		if _, err := reportFilterFromValues(bad); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
	if f, _ := reportFilterFromValues(url.Values{"from": {"2026-01-01"}, "to": {"2026-12-31"}}); f.Grain != "month" {
		t.Errorf("year grain %s", f.Grain)
	}
	if f, _ := reportFilterFromValues(url.Values{"from": {"2026-09-01"}, "to": {"2026-12-01"}}); f.Grain != "week" {
		t.Errorf("quarter grain %s", f.Grain)
	}
	if posixOffset(19800) != "<+0530>-05:30" || posixOffset(-12600) != "<-0330>+03:30" {
		t.Error("posixOffset", posixOffset(19800), posixOffset(-12600))
	}
	if csvSafe("=HYPERLINK()") != "'=HYPERLINK()" || csvSafe("hello") != "hello" || csvSafe("") != "" {
		t.Error("csvSafe")
	}
}

func TestReports(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_reports")
	svc := &Service{DB: pool}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc) VALUES ('support@acme.io', 'support@acme.io', 'Support', '\x00') RETURNING id`)
	asha := one(`INSERT INTO users (email, password_hash, name, role, modules) VALUES ('asha@acme.io','x','Asha','agent','{tickets}') RETURNING id`)
	proj := one(`INSERT INTO ticket_projects (key, name) VALUES ('SUP', 'Support') RETURNING id`)
	other := one(`INSERT INTO ticket_projects (key, name) VALUES ('OPS', 'Ops') RETURNING id`)
	d := func(s string) time.Time { v, _ := time.Parse("2006-01-02 15:04", s); return v }
	ticket := func(subject, created string, automated bool, assignee any) int64 {
		return one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, created_at, automated, assignee_id, project_id, priority)
			VALUES ($1, $2, 'cust@c.io', 'Cust', $3, $4, $5, $6, 'high') RETURNING id`, mb, subject, d(created), automated, assignee, proj)
	}
	msg := func(tid int64, dir, kind, at string, author any) {
		exec(`INSERT INTO messages (ticket_id, mailbox_id, direction, kind, sent_at, author_id) VALUES ($1, $2, $3, $4, $5, $6)`, tid, mb, dir, kind, d(at), author)
	}
	// status moves the ticket and dates the log row the trigger wrote.
	status := func(tid int64, st, at string) {
		exec(`UPDATE tickets SET status = $2 WHERE id = $1`, tid, st)
		exec(`UPDATE ticket_status_log SET at = $2 WHERE id = (SELECT max(id) FROM ticket_status_log WHERE ticket_id = $1)`, tid, d(at))
	}

	t1 := ticket("=SUM(A1)", "2026-12-02 10:00", false, asha)
	msg(t1, "in", "", "2026-12-02 10:00", nil)
	msg(t1, "out", "", "2026-12-02 11:00", asha) // 60 min
	status(t1, "resolved", "2026-12-03 10:00")   // 1440 min, by Asha

	t2 := ticket("reopened", "2026-12-04 09:00", false, nil)
	msg(t2, "in", "", "2026-12-04 09:00", nil)
	msg(t2, "out", "notice", "2026-12-04 09:01", nil) // auto-ack: not a reply
	msg(t2, "out", "", "2026-12-04 13:00", asha)      // 240 min
	status(t2, "resolved", "2026-12-05 09:00")
	status(t2, "open", "2026-12-06 09:00")

	t3 := ticket("newsletter", "2026-12-03 08:00", true, nil)
	msg(t3, "in", "", "2026-12-03 08:00", nil)
	t4 := ticket("last week", "2026-11-28 10:00", false, nil)
	msg(t4, "in", "", "2026-11-28 10:00", nil)
	msg(t4, "out", "", "2026-11-28 10:30", asha)
	status(t4, "open", "2026-11-28 10:30")
	t5 := ticket("spam", "2026-12-02 10:00", false, nil)
	status(t5, "spam", "2026-12-02 11:00")
	t6 := ticket("we wrote first", "2026-12-05 12:00", false, asha)
	msg(t6, "out", "", "2026-12-05 12:00", asha)
	status(t6, "open", "2026-12-05 12:00")

	f, err := reportFilterFromValues(url.Values{"from": {"2026-12-01"}, "to": {"2026-12-07"}, "tz": {"UTC"}})
	if err != nil {
		t.Fatal(err)
	}
	ov, err := svc.OverviewReport(ctx, f)
	if err != nil {
		t.Fatal(err)
	}
	c := ov.Current
	if c.Created != 3 || c.Resolved != 2 || c.Reopened != 1 || c.Replies != 3 || c.AwaitingReply != 0 {
		t.Fatalf("current %+v", c)
	}
	if c.FirstResponse.N != 2 || *c.FirstResponse.Median != 150 || *c.Resolution.Median != 1440 {
		t.Fatalf("times %+v %+v", c.FirstResponse, c.Resolution)
	}
	if ov.Previous.Created != 1 || *ov.Previous.FirstResponse.Median != 30 {
		t.Fatalf("previous %+v", ov.Previous)
	}
	if ov.Now.Unresolved != 3 || ov.Now.Open != 3 {
		t.Fatalf("now %+v", ov.Now)
	}
	if len(ov.Series) != 7 || ov.Series[1].Bucket != "2026-12-02" || *ov.Series[1].Values["created"] != 1 || *ov.Series[2].Values["resolved"] != 1 {
		t.Fatalf("series %+v", ov.Series)
	}

	// Old zone names still work (browsers report Asia/Calcutta).
	for _, tz := range []string{"Asia/Calcutta", "Asia/Kolkata"} {
		fz, _ := reportFilterFromValues(url.Values{"from": {"2026-12-01"}, "to": {"2026-12-07"}, "tz": {tz}})
		if _, err := svc.OverviewReport(ctx, fz); err != nil {
			t.Fatalf("%s: %v", tz, err)
		}
	}
	if z := svc.pgZone(ctx, "Asia/Calcutta", f.From); z != "Asia/Kolkata" && z != "Asia/Calcutta" {
		t.Errorf("pgZone %s", z)
	}

	// Automated mail only when asked for; spam never.
	fa := f
	fa.Automated = true
	if ova, _ := svc.OverviewReport(ctx, fa); ova.Current.Created != 4 {
		t.Fatalf("with automated %d", ova.Current.Created)
	}
	// An agent limited to another project sees nothing.
	sc := access.With(ctx, &access.Scope{Limits: map[string][]int64{access.Tickets: {other}}})
	if ovs, _ := svc.OverviewReport(sc, f); ovs.Current.Created != 0 || ovs.Now.Unresolved != 0 {
		t.Fatalf("scoped %+v", ovs.Current)
	}

	vol, err := svc.VolumeReport(ctx, f)
	if err != nil {
		t.Fatal(err)
	}
	if vol.Heatmap[2][10] != 1 || vol.Created != 3 || vol.PrevCreated != 1 || len(vol.Customers) != 1 || vol.Customers[0].Count != 3 {
		t.Fatalf("volume %+v", vol)
	}

	tr, err := svc.TimesReport(ctx, f)
	if err != nil {
		t.Fatal(err)
	}
	if tr.FirstDist[1].Key != "1to4h" || tr.FirstDist[1].Count != 1 || tr.FirstDist[2].Count != 1 || tr.OneTouch != 2 || tr.ByPriority[1].Created != 3 {
		t.Fatalf("times %+v", tr)
	}

	ag, err := svc.AgentsReport(ctx, f)
	if err != nil {
		t.Fatal(err)
	}
	var a, none *AgentRow
	for i := range ag.Agents {
		switch ag.Agents[i].ID {
		case asha:
			a = &ag.Agents[i]
		case 0:
			none = &ag.Agents[i]
		}
	}
	if a == nil || a.Resolved != 1 || a.Replies != 3 || a.FirstReplies != 2 || *a.FRMedian != 150 || a.Open != 1 {
		t.Fatalf("asha %+v", a)
	}
	if none == nil || none.Resolved != 1 || none.Open != 2 || ag.Agents[len(ag.Agents)-1].ID != 0 {
		t.Fatalf("unassigned %+v", none)
	}
	if len(ag.Groups) != 1 || ag.Groups[0].Created != 3 {
		t.Fatalf("groups %+v", ag.Groups)
	}

	bl, err := svc.BacklogReport(ctx, f)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]float64{"2026-12-01": 1, "2026-12-02": 2, "2026-12-03": 1, "2026-12-04": 2, "2026-12-05": 2, "2026-12-06": 3}
	for _, p := range bl.Series {
		if w, ok := want[p.Bucket]; ok && *p.Values["unresolved"] != w {
			t.Errorf("backlog %s = %v, want %v", p.Bucket, *p.Values["unresolved"], w)
		}
	}
	if bl.Reopened != 1 || len(bl.MostReopened) != 1 || bl.MostReopened[0].ID != t2 || len(bl.Oldest) != 3 || bl.Oldest[0].ID != t4 {
		t.Fatalf("backlog %+v", bl)
	}

	// SLA: the first-response target counts customer tickets only.
	cal := one(`INSERT INTO business_calendars (name, time_zone, all_day) VALUES ('24x7', 'UTC', true) RETURNING id`)
	pol := one(`INSERT INTO sla_policies (name, calendar_id, targets) VALUES ('Std', $1, '{}') RETURNING id`, cal)
	exec(`UPDATE tickets SET sla_policy_id = $1, first_responded_at = created_at + interval '1 hour' WHERE id = ANY($2)`, pol, []int64{t1, t6})
	exec(`UPDATE tickets SET sla_policy_id = $1, response_breached = true WHERE id = $2`, pol, t2)
	sr, err := svc.SLAReport(ctx, f)
	if err != nil {
		t.Fatal(err)
	}
	if s := sr.Current.SLA; s.WithPolicy != 3 || s.RespMet != 1 || s.RespBreached != 1 || s.RespPending != 0 || s.ResMet != 1 || sr.NoPolicy != 0 || len(sr.ByPolicy) != 1 {
		t.Fatalf("sla %+v no_policy=%d", s, sr.NoPolicy)
	}

	// CSV export: every matching ticket, formulas defused.
	var buf bytes.Buffer
	n, err := svc.ExportTickets(ctx, ListFilter{View: "all"}, time.UTC, &buf)
	if err != nil || n != 5 {
		t.Fatalf("export %d %v", n, err)
	}
	recs, err := csv.NewReader(&buf).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if recs[0][0] != "ID" || len(recs) != 6 || !strings.Contains(strings.Join(recs[0], ","), "First reply") {
		t.Fatalf("csv %v", recs[0])
	}
	found := false
	for _, r := range recs[1:] {
		if r[1] == "'=SUM(A1)" && r[10] == "Asha" && r[4] == "resolved" && r[6] == "Email" {
			found = true
		}
	}
	if !found {
		t.Fatalf("t1 row missing: %v", recs)
	}
}
