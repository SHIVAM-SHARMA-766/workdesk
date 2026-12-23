package crm

import (
	"context"
	"errors"
	"fmt"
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
	case 3, 4:
		return &helpdesk.TicketBrief{ID: id, RequesterName: "Lena", RequesterEmail: "lena@initech.io"}, nil
	}
	return nil, entity.ErrNotFound
}

func (fakeMail) MailHistory(_ context.Context, emails []string, _ helpdesk.MailQuery) ([]helpdesk.MailItem, error) {
	for _, e := range emails {
		if e == "priya@acme.io" {
			return []helpdesk.MailItem{{MessageID: 7, TicketID: 1, Direction: "in", Subject: "Next steps", SentAt: time.Date(2026, 12, 5, 9, 0, 0, 0, time.UTC)}}, nil
		}
	}
	return []helpdesk.MailItem{}, nil
}

func (fakeMail) MailStats(_ context.Context, _ []string) (helpdesk.MailStats, error) {
	return helpdesk.MailStats{}, nil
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

	defer func() {
		// Every change to contacts and companies is in the audit log.
		co, err := svc.SaveCompany(ctx, 0, CompanyInput{Name: sp("Audit Co")})
		if err == nil {
			_, err = svc.SaveCompany(ctx, co.ID, CompanyInput{Website: sp("https://audit.example")})
		}
		var c Contact
		if err == nil {
			c, err = svc.SaveContact(ctx, 0, ContactInput{Name: sp("Audit Person")})
		}
		if err == nil {
			err = svc.DeleteContact(ctx, c.ID)
		}
		if err != nil {
			t.Fatal(err)
		}
		var got string
		pool.QueryRow(ctx, `SELECT string_agg(entity_type || ':' || action, ',' ORDER BY entity_type, action) FROM (SELECT DISTINCT entity_type, action FROM activity WHERE entity_type IN ('contact','company')) a`).Scan(&got)
		for _, w := range []string{"company:created", "company:updated", "contact:created", "contact:updated", "contact:deleted"} {
			if !strings.Contains(got, w) {
				t.Errorf("audit lacks %s: %s", w, got)
			}
		}
	}()
	// Empty state must serialise as [] (the UI calls .find on it).
	if ev, err := (&Service{DB: pool}).Events(ctx, clock, clock.AddDate(0, 0, 30)); err != nil || ev == nil {
		t.Fatalf("empty events must be non-nil: %v %v", ev, err)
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
	// A phone number is found however it is typed (for logging a call).
	if _, err := svc.SaveContact(ctx, amit.ID, ContactInput{Phone: sp("+91 98765-43210")}); err != nil {
		t.Fatal(err)
	}
	for q, want := range map[string]int{"98765 43210": 1, "(987) 654": 1, "12": 0, "55555": 0} {
		if got, err := svc.Contacts(ctx, q, 0); err != nil || len(got) != want {
			t.Fatalf("phone search %q: %d %v", q, len(got), err)
		}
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

	// Requesters of real tickets are filed as contacts in bulk; automated
	// mail, spam, our own mailboxes and existing contacts are left out.
	if _, err := pool.Exec(ctx, `INSERT INTO mailboxes (email, username, password_enc) VALUES ('support@desk.io', 'x', '\x00')`); err != nil {
		t.Fatal(err)
	}
	for _, tk := range []struct {
		id        int64
		email     string
		automated bool
		status    string
	}{{1, "priya@acme.io", false, "open"}, {3, "lena@initech.io", false, "open"}, {4, "lena@initech.io", false, "closed"},
		{5, "noreply@shop.io", true, "open"}, {6, "spam@bad.io", false, "spam"}, {7, "support@desk.io", false, "open"}} {
		if _, err := pool.Exec(ctx, `INSERT INTO tickets (id, mailbox_id, subject, requester_email, requester_name, status, automated, last_message_at)
			OVERRIDING SYSTEM VALUE VALUES ($1, (SELECT id FROM mailboxes LIMIT 1), 's', $2, '', $3, $4, now())`, tk.id, tk.email, tk.status, tk.automated); err != nil {
			t.Fatal(err)
		}
	}
	if n, err := svc.RequestersWithoutContact(ctx); err != nil || n != 1 {
		t.Fatalf("pending requesters: %d %v", n, err)
	}
	if n, err := svc.ContactsFromTickets(ctx); err != nil || n != 1 {
		t.Fatalf("made from tickets: %d %v", n, err)
	}
	if lena, err := svc.ContactByEmail(ctx, "lena@initech.io"); err != nil || lena.CompanyName != "Initech" {
		t.Fatalf("lena: %+v %v", lena, err)
	}
	if n, _ := svc.RequestersWithoutContact(ctx); n != 0 {
		t.Fatalf("still pending: %d", n)
	}

	// Timeline: manual entries plus email from the helpdesk.
	if _, err := svc.AddInteraction(ctx, InteractionInput{ContactID: &priya.ID, Kind: "call", Body: "Intro call, 30 min"}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AddInteraction(ctx, InteractionInput{Kind: "note", Body: "orphan"}); !errors.Is(err, ErrInvalid) {
		t.Fatal("interaction without target accepted")
	}
	cd, err := svc.ContactHistory(ctx, priya.ID, HistoryQuery{})
	if err != nil || len(cd.Items) != 2 || cd.Items[0].Kind != "call" || cd.Items[1].Kind != "email_in" {
		t.Fatalf("history: %+v %v", cd, err)
	}

	// Company detail: contacts and the merged timeline.
	acme := *priya.CompanyID
	if _, err := svc.AddInteraction(ctx, InteractionInput{CompanyID: &acme, Kind: "note", Body: "Met at a meetup"}); err != nil {
		t.Fatal(err)
	}
	co, err := svc.CompanyDetail(ctx, acme)
	if err != nil || len(co.Contacts) != 1 || co.Company.Contacts != 1 {
		t.Fatalf("company detail: %+v %v", co, err)
	}
	if ch, err := svc.CompanyHistory(ctx, acme, HistoryQuery{}); err != nil || len(ch.Items) != 3 {
		t.Fatalf("company history: %+v %v", ch, err)
	}

	// Calendar + ICS.
	ev, err := svc.Events(ctx, clock, clock.AddDate(0, 0, 30))
	kinds := map[string]int{}
	for _, e := range ev {
		kinds[e.Kind]++
	}
	if err != nil || len(ev) != 1 || kinds["due"] != 1 {
		t.Fatalf("events: %v %v", kinds, err)
	}
	long := Event{UID: "x", Title: strings.Repeat("Ünïcode, title; ", 12), Start: clock, End: clock.Add(time.Hour), Where: "Room 1", Href: "/x"}
	ics := svc.ICS(append(ev, long), clock)
	for _, line := range strings.Split(strings.TrimSuffix(ics, "\r\n"), "\r\n") {
		if len(line) > 75 {
			t.Fatalf("unfolded line (%d): %q", len(line), line)
		}
	}
	unfolded := strings.ReplaceAll(ics, "\r\n ", "")
	if !strings.Contains(unfolded, "SUMMARY:Due: JH-2 Update CV") || !strings.Contains(unfolded, "DTSTART;VALUE=DATE:20261210") ||
		!strings.Contains(unfolded, "URL:https://desk.example/boards/1?issue=9") || !strings.HasPrefix(ics, "BEGIN:VCALENDAR\r\n") {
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

	// Search and resolvers.
	res, err := svc.Search(ctx, "priya", 10)
	if err != nil || len(res) == 0 || res[0].Type != "contact" {
		t.Fatalf("search: %+v %v", res, err)
	}
	if res, _ := svc.Search(ctx, "acme", 10); len(res) == 0 {
		t.Fatal("company search found nothing")
	}
	if l, href, err := svc.ResolveCompany(ctx, acme); err != nil || l != "Acme" || href != fmt.Sprintf("/contacts/companies/%d", acme) {
		t.Fatalf("resolve: %s %s %v", l, href, err)
	}
	if _, _, err := svc.ResolveContact(ctx, 999999); !errors.Is(err, entity.ErrNotFound) {
		t.Fatalf("resolve missing contact: %v", err)
	}

	// Companies delete, unless old job-application records still hang off them.
	if _, err := pool.Exec(ctx, `INSERT INTO applications (company_id, role) VALUES ($1, 'SRE')`, acmeless.ID); err != nil {
		t.Fatal(err)
	}
	if err := svc.DeleteCompany(ctx, acmeless.ID); !errors.Is(err, ErrConflict) {
		t.Fatalf("company with archived applications deleted: %v", err)
	}
	if err := svc.DeleteCompany(ctx, acme); err != nil {
		t.Fatalf("delete company: %v", err)
	}
}
