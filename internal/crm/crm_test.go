package crm

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/boards"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

type fakeMail struct{}

func (fakeMail) TicketBrief(_ context.Context, id int64) (*helpdesk.TicketBrief, error) {
	switch id {
	case 1:
		return &helpdesk.TicketBrief{ID: 1, Subject: "Interview", RequesterName: "Priya Nair", RequesterEmail: "Priya@Acme.io"}, nil
	case 2:
		return &helpdesk.TicketBrief{ID: 2, RequesterEmail: "ravi.k@gmail.com"}, nil
	}
	return nil, entity.ErrNotFound
}

func (fakeMail) MailWith(_ context.Context, emails []string, _ int) ([]helpdesk.MailRef, error) {
	for _, e := range emails {
		if e == "priya@acme.io" {
			return []helpdesk.MailRef{{TicketID: 1, Direction: "in", Subject: "Next steps", SentAt: time.Date(2026, 12, 5, 9, 0, 0, 0, time.UTC)}}, nil
		}
	}
	return []helpdesk.MailRef{}, nil
}

type fakeDue struct{}

func (fakeDue) DueBetween(_ context.Context, _, _ string) ([]boards.DueRef, error) {
	return []boards.DueRef{{ID: 9, Key: "JH-2", Title: "Update CV", Due: "2026-12-10", Href: "/boards/1?issue=9"}}, nil
}

func sp(s string) *string { return &s }

func TestCRM(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "crm")
	clock := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	svc := &Service{DB: pool, Files: &files.Store{Dir: t.TempDir()}, Mail: fakeMail{}, Due: fakeDue{}, PublicURL: "https://desk.example", Now: func() time.Time { return clock }}

	// Empty state must serialise as [] (the UI calls .find on it).
	if up, err := svc.Upcoming(ctx); err != nil || up == nil {
		t.Fatalf("empty upcoming must be non-nil: %v %v", up, err)
	}

	// Companies and contacts.
	acmeless, err := svc.SaveCompany(ctx, 0, CompanyInput{Name: sp("Globex"), Domain: sp("https://www.Globex.com/careers")})
	if err != nil || acmeless.Domain != "globex.com" {
		t.Fatalf("company: %+v %v", acmeless, err)
	}
	if _, err := svc.SaveCompany(ctx, 0, CompanyInput{Name: sp("globex")}); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate company: %v", err)
	}
	amit, err := svc.SaveContact(ctx, 0, ContactInput{Name: sp("Amit"), Emails: &[]string{"Amit@Globex.com", "amit@globex.com"}, CompanyName: sp("Globex"), Title: sp("EM")})
	if err != nil || len(amit.Emails) != 1 || amit.CompanyID == nil || *amit.CompanyID != acmeless.ID {
		t.Fatalf("contact: %+v %v", amit, err)
	}
	if _, err := svc.SaveContact(ctx, 0, ContactInput{Name: sp("Clash"), Emails: &[]string{"amit@globex.com"}}); !errors.Is(err, ErrConflict) || !strings.Contains(err.Error(), "Amit") {
		t.Fatalf("email owned by another contact: %v", err)
	}
	if _, err := svc.SaveContact(ctx, 0, ContactInput{Name: sp("Bad"), Emails: &[]string{"not an email"}}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad email: %v", err)
	}
	if c, _ := svc.SaveContact(ctx, amit.ID, ContactInput{CompanyID: new(int64)}); c.CompanyID != nil {
		t.Fatal("company_id 0 should clear the company")
	}

	// Ticket -> contact, with company from the domain; free mail gets none.
	priya, created, err := svc.FromTicket(ctx, 1)
	if err != nil || !created || priya.Name != "Priya Nair" || priya.CompanyName != "Acme" || priya.Emails[0] != "priya@acme.io" {
		t.Fatalf("from ticket: %+v %v %v", priya, created, err)
	}
	if again, created, _ := svc.FromTicket(ctx, 1); created || again.ID != priya.ID {
		t.Fatal("second call should return the same contact")
	}
	if ravi, _, err := svc.FromTicket(ctx, 2); err != nil || ravi.CompanyID != nil || ravi.Name != "ravi.k" {
		t.Fatalf("free-mail contact: %+v %v", ravi, err)
	}
	if _, _, err := svc.FromTicket(ctx, 99); err == nil {
		t.Fatal("unknown ticket")
	}

	// Timeline: manual entries plus email from the helpdesk.
	if _, err := svc.AddInteraction(ctx, InteractionInput{ContactID: &priya.ID, Kind: "call", Body: "Intro call, 30 min"}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AddInteraction(ctx, InteractionInput{Kind: "note", Body: "orphan"}); !errors.Is(err, ErrInvalid) {
		t.Fatal("interaction without target accepted")
	}
	cd, err := svc.ContactDetail(ctx, priya.ID)
	if err != nil || len(cd.Timeline) != 2 || cd.Timeline[0].Kind != "call" || cd.Timeline[1].Kind != "email_in" {
		t.Fatalf("timeline: %+v %v", cd, err)
	}

	// Applications and the pipeline.
	app, err := svc.CreateApp(ctx, AppInput{CompanyName: sp("acme"), Role: sp("DevOps Engineer"), Status: sp("applied"), RecruiterContactID: &priya.ID})
	if err != nil || app.CompanyName != "Acme" || app.AppliedAt == nil || *app.AppliedAt != "2026-12-09" || app.RecruiterName != "Priya Nair" {
		t.Fatalf("create app: %+v %v", app, err)
	}
	wish, _ := svc.CreateApp(ctx, AppInput{CompanyID: &acmeless.ID, Role: sp("SRE")})
	if wish.Status != "wishlist" || wish.AppliedAt != nil {
		t.Fatalf("wishlist app: %+v", wish)
	}
	if _, err := svc.CreateApp(ctx, AppInput{Role: sp("x")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("app without company: %v", err)
	}
	if _, err := svc.CreateApp(ctx, AppInput{CompanyName: sp("Acme"), Role: sp("x"), URL: sp("javascript:alert(1)")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad url: %v", err)
	}
	moved, err := svc.Move(ctx, wish.ID, MoveInput{Status: "applied", BeforeID: app.ID})
	if err != nil || moved.Status != "applied" || moved.AppliedAt == nil || moved.Position >= app.Position {
		t.Fatalf("move: %+v %v", moved, err)
	}

	// A scheduled round moves the application to interviewing.
	// "Next round" is judged by the database's now(), so schedule from real time.
	when := time.Now().UTC().Truncate(time.Hour).Add(26 * time.Hour)
	r1, err := svc.AddRound(ctx, app.ID, RoundInput{Kind: sp("system_design"), ScheduledAt: &when, Interviewers: sp("Amit, Sara"), Location: sp("https://meet.example/abc")})
	if err != nil || r1.Name != "Round 1" {
		t.Fatalf("round: %+v %v", r1, err)
	}
	if c, _ := svc.card(ctx, app.ID); c.Status != "interviewing" || c.NextRoundAt == nil || c.Rounds != 1 {
		t.Fatalf("after round: %+v", c)
	}
	if _, err := svc.AddRound(ctx, app.ID, RoundInput{Kind: sp("karaoke")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad round kind: %v", err)
	}

	// Offer moves to "offer"; comparison computes first-year totals.
	off, err := svc.SaveOffer(ctx, app.ID, OfferInput{Base: 2400000, Variable: 240000, JoiningBonus: 100000, WorkMode: "hybrid", Deadline: "2026-12-15"})
	if err != nil || off.FirstYear != 2740000 || off.Status != "offer" || off.Currency != "INR" {
		t.Fatalf("offer: %+v %v", off, err)
	}
	if _, err := svc.SaveOffer(ctx, app.ID, OfferInput{Base: -1}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("negative offer: %v", err)
	}
	// Closing stamps closed_at.
	if c, _ := svc.UpdateApp(ctx, wish.ID, AppInput{Status: sp("rejected")}); c.Status != "rejected" {
		t.Fatalf("reject: %+v", c)
	}
	var closed bool
	pool.QueryRow(ctx, `SELECT closed_at IS NOT NULL FROM applications WHERE id=$1`, wish.ID).Scan(&closed)
	if !closed {
		t.Fatal("closed_at not set")
	}

	// Question bank.
	q1, err := svc.SaveQuestion(ctx, 0, QuestionInput{ApplicationID: &app.ID, RoundID: &r1.ID, Topic: sp("Kubernetes"), Question: sp("How does a Deployment roll back?"), Confidence: new(int)})
	if err != nil || q1.CompanyName != "Acme" {
		t.Fatalf("question: %+v %v", q1, err)
	}
	svc.SaveQuestion(ctx, 0, QuestionInput{Topic: sp("Terraform"), Question: sp("Explain state locking"), MyAnswer: sp("DynamoDB lock table")})
	if qs, _ := svc.Questions(ctx, QuestionFilter{Query: "rollb"}); len(qs) != 0 {
		t.Fatalf("prefix should not match mid-word: %d", len(qs))
	}
	if qs, _ := svc.Questions(ctx, QuestionFilter{Query: "deploy"}); len(qs) != 1 {
		t.Fatalf("question search: %d", len(qs))
	}
	if ts, _ := svc.Topics(ctx); len(ts) != 2 {
		t.Fatalf("topics: %v", ts)
	}
	if bad := 9; true {
		if _, err := svc.SaveQuestion(ctx, q1.ID, QuestionInput{Confidence: &bad}); !errors.Is(err, ErrInvalid) {
			t.Fatalf("confidence bound: %v", err)
		}
	}
	d, err := svc.AppDetail(ctx, app.ID)
	if err != nil || len(d.Rounds) != 1 || d.Offer == nil || len(d.Questions) != 1 || len(d.Timeline) != 2 {
		t.Fatalf("app detail: rounds=%d offer=%v q=%d timeline=%d err=%v", len(d.Rounds), d.Offer != nil, len(d.Questions), len(d.Timeline), err)
	}

	// Follow-up overdue shows up in Upcoming.
	past := clock.Add(-48 * time.Hour)
	svc.UpdateApp(ctx, app.ID, AppInput{FollowUpAt: &past})
	up, _ := svc.Upcoming(ctx)
	if len(up) < 2 || !strings.Contains(up[0].Title, "overdue") {
		t.Fatalf("upcoming: %+v", up)
	}

	// Calendar + ICS.
	ev, err := svc.Events(ctx, clock, clock.AddDate(0, 0, 30))
	kinds := map[string]int{}
	for _, e := range ev {
		kinds[e.Kind]++
	}
	if err != nil || kinds["interview"] != 1 || kinds["offer_deadline"] != 1 || kinds["due"] != 1 {
		t.Fatalf("events: %v %v", kinds, err)
	}
	ics := svc.ICS(ev, clock)
	for _, line := range strings.Split(strings.TrimSuffix(ics, "\r\n"), "\r\n") {
		if len(line) > 75 {
			t.Fatalf("unfolded line (%d): %q", len(line), line)
		}
	}
	unfolded := strings.ReplaceAll(ics, "\r\n ", "")
	if !strings.Contains(unfolded, `SUMMARY:Interview: Acme\, DevOps Engineer (Round 1) with Amit\, Sara`) ||
		!strings.Contains(unfolded, "DTSTART:"+when.Format("20060102T150405Z")) || !strings.Contains(unfolded, "DTSTART;VALUE=DATE:20261215") ||
		!strings.Contains(unfolded, "TRIGGER:-PT30M") || !strings.HasPrefix(ics, "BEGIN:VCALENDAR\r\n") {
		t.Fatalf("ics:\n%s", unfolded)
	}
	get := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", path, nil)
		req.SetPathValue("file", strings.TrimPrefix(path, "/cal/"))
		rec := httptest.NewRecorder()
		svc.ServeICS(rec, req)
		return rec
	}
	if rec := get("/cal/nonexistenttokennonexistent.ics"); rec.Code != 404 {
		t.Fatalf("unknown feed: %d", rec.Code)
	}
	feedURL, err := svc.RotateFeed(ctx)
	if err != nil || !strings.HasPrefix(feedURL, "https://desk.example/cal/") {
		t.Fatalf("rotate: %s %v", feedURL, err)
	}
	path := strings.TrimPrefix(feedURL, "https://desk.example")
	if rec := get(path); rec.Code != 200 || !strings.Contains(rec.Body.String(), "BEGIN:VEVENT") || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/calendar") {
		t.Fatalf("feed: %d %s", rec.Code, rec.Header().Get("Content-Type"))
	}
	if st, _ := svc.Feed(ctx); !st.Active || st.LastUsedAt == nil {
		t.Fatalf("feed status: %+v", st)
	}
	newURL, _ := svc.RotateFeed(ctx)
	if rec := get(path); rec.Code != 404 {
		t.Fatal("rotated-out feed still works")
	}
	svc.RevokeFeed(ctx)
	if rec := get(strings.TrimPrefix(newURL, "https://desk.example")); rec.Code != 404 {
		t.Fatal("revoked feed still works")
	}

	// Resume upload and raw-upload guard.
	if err := svc.PutResume(ctx, app.ID, "text/html", "x.html", strings.NewReader("<script>")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("html resume: %v", err)
	}
	if err := svc.PutResume(ctx, app.ID, "application/pdf", "../../etc/Shivam CV.pdf", strings.NewReader("%PDF-1.7")); err != nil {
		t.Fatal(err)
	}
	if _, name, _ := svc.Resume(ctx, app.ID); name != "resume.pdf" {
		t.Fatalf("path-like name should be replaced: %q", name)
	}
	for path, want := range map[string]bool{"/api/applications/5/resume": true, "/api/applications/5/resume/x": false, "/api/drawings/5/files/a": false} {
		r := httptest.NewRequest(http.MethodPut, path, nil)
		r.Header.Set("Content-Type", "application/pdf")
		if IsRawUpload(r) != want {
			t.Errorf("IsRawUpload(%s) != %v", path, want)
		}
	}

	// Search and resolvers.
	res, err := svc.Search(ctx, "priya", 10)
	if err != nil || len(res) == 0 || res[0].Type != "contact" {
		t.Fatalf("search: %+v %v", res, err)
	}
	if res, _ := svc.Search(ctx, "locking", 10); len(res) != 1 || res[0].Type != "question" {
		t.Fatalf("question search: %+v", res)
	}
	if l, href, err := svc.ResolveApplication(ctx, app.ID); err != nil || l != "Acme: DevOps Engineer" || !strings.Contains(href, "app=") {
		t.Fatalf("resolve: %s %s %v", l, href, err)
	}
	if err := svc.DeleteCompany(ctx, acmeless.ID); !errors.Is(err, ErrConflict) {
		t.Fatalf("company with applications deleted: %v", err)
	}
}
