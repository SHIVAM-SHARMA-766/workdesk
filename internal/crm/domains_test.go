package crm

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestCompanyDomains(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "crm_domains")
	svc := &Service{DB: pool, Files: &files.Store{Dir: t.TempDir()}, Mail: fakeMail{}, Due: fakeDue{}}
	hd := &helpdesk.Service{DB: pool}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}

	// A contact saved before the company had a domain.
	early, err := svc.SaveContact(ctx, 0, ContactInput{Name: sp("Early Bird"), Emails: &[]string{"early@ops.acme.io"}})
	if err != nil || early.CompanyID != nil {
		t.Fatalf("early: %+v %v", early, err)
	}

	// Domains are cleaned, deduplicated and validated.
	acme, err := svc.SaveCompany(ctx, 0, CompanyInput{Name: sp("Acme"), Domains: &[]string{"https://www.Acme.io/about", "@acme.io", "sam@acme.co.uk", " "}})
	if err != nil || strings.Join(acme.Domains, ",") != "acme.co.uk,acme.io" || acme.Domain != "acme.co.uk, acme.io" {
		t.Fatalf("acme: %+v %v", acme, err)
	}
	if acme.Linked != 1 {
		t.Fatalf("linked %d, want the early contact", acme.Linked)
	}
	if c, _ := svc.ContactByEmail(ctx, "early@ops.acme.io"); c.CompanyID == nil || *c.CompanyID != acme.ID {
		t.Fatalf("early not linked: %+v", c)
	}
	for _, bad := range [][]string{{"gmail.com"}, {"not a domain"}, {"acme"}, {"-x.com"}} {
		if _, err := svc.SaveCompany(ctx, acme.ID, CompanyInput{Domains: &bad}); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%v accepted: %v", bad, err)
		}
	}
	tooMany := make([]string, MaxDomains+1)
	for i := range tooMany {
		tooMany[i] = "d" + string(rune('a'+i)) + ".example"
	}
	if _, err := svc.SaveCompany(ctx, acme.ID, CompanyInput{Domains: &tooMany}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("too many accepted: %v", err)
	}

	// A domain belongs to one company.
	globex, err := svc.SaveCompany(ctx, 0, CompanyInput{Name: sp("Globex"), Domain: sp("globex.com")})
	if err != nil || strings.Join(globex.Domains, ",") != "globex.com" {
		t.Fatalf("globex: %+v %v", globex, err)
	}
	if _, err := svc.SaveCompany(ctx, globex.ID, CompanyInput{Domains: &[]string{"globex.com", "acme.io"}}); !errors.Is(err, ErrConflict) || !strings.Contains(err.Error(), "acme.io already belongs to Acme") {
		t.Fatalf("taken domain: %v", err)
	}
	if g, _ := svc.Company(ctx, globex.ID); strings.Join(g.Domains, ",") != "globex.com" {
		t.Fatalf("failed save changed domains: %v", g.Domains)
	}
	// Saving without domains leaves them; an empty list clears them.
	if c, _ := svc.SaveCompany(ctx, acme.ID, CompanyInput{Location: sp("Pune")}); len(c.Domains) != 2 {
		t.Fatalf("domains lost: %v", c.Domains)
	}

	// New contacts join by domain, unless a company is named.
	pat, err := svc.SaveContact(ctx, 0, ContactInput{Name: sp("Pat"), Emails: &[]string{"pat@acme.co.uk"}})
	if err != nil || pat.CompanyID == nil || *pat.CompanyID != acme.ID {
		t.Fatalf("pat: %+v %v", pat, err)
	}
	lee, err := svc.SaveContact(ctx, 0, ContactInput{Name: sp("Lee"), Emails: &[]string{"lee@acme.io"}, CompanyID: &globex.ID})
	if err != nil || lee.CompanyID == nil || *lee.CompanyID != globex.ID {
		t.Fatalf("lee: %+v %v", lee, err)
	}

	// Tickets show the requester's company: their contact's first, then the
	// domain (subdomains too); free mail has none. The list filters by it.
	mb := one(`INSERT INTO mailboxes (email, username, password_enc) VALUES ('support@desk.example', 'support@desk.example', '\x00') RETURNING id`)
	tk := func(email string) int64 {
		return one(`INSERT INTO tickets (mailbox_id, subject, requester_email) VALUES ($1, 'Hi', $2) RETURNING id`, mb, email)
	}
	byDomain, bySub, byContact, free, none := tk("New.Person@ACME.io"), tk("ops@eu.acme.co.uk"), tk("lee@acme.io"), tk("x@gmail.com"), tk("x@unknown.example")
	want := map[int64]int64{byDomain: acme.ID, bySub: acme.ID, byContact: globex.ID, free: 0, none: 0}
	admin := access.WithUser(ctx, 1)
	for id, cid := range want {
		dd, err := hd.GetTicket(admin, id, false)
		if err != nil {
			t.Fatal(err)
		}
		d := dd.Ticket
		got := int64(0)
		if d.CompanyID != nil {
			got = *d.CompanyID
		}
		if got != cid || (cid == acme.ID && d.CompanyName != "Acme") {
			t.Fatalf("ticket %d (%s): company %d %q, want %d", id, d.RequesterEmail, got, d.CompanyName, cid)
		}
	}
	list := func(companies ...int64) map[int64]bool {
		t.Helper()
		res, err := hd.ListTickets(admin, helpdesk.ListFilter{View: "all", Companies: companies})
		if err != nil {
			t.Fatal(err)
		}
		out := map[int64]bool{}
		for _, x := range res.Items {
			out[x.ID] = true
		}
		return out
	}
	if got := list(acme.ID); len(got) != 2 || !got[byDomain] || !got[bySub] {
		t.Fatalf("acme filter: %v", got)
	}
	if got := list(0); len(got) != 2 || !got[free] || !got[none] {
		t.Fatalf("no company filter: %v", got)
	}

	// The companies list counts the same tickets: all but spam, and the ones
	// still in play. Last activity is the newest ticket mail or interaction.
	if _, err := pool.Exec(ctx, `UPDATE tickets SET status='resolved', last_message_at = now() - interval '3 days' WHERE id=$1`, bySub); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE tickets SET status='spam' WHERE id=$1`, byContact); err != nil {
		t.Fatal(err)
	}
	one(`INSERT INTO interactions (company_id, kind, body, at) VALUES ($1, 'call', 'Renewal', now() + interval '1 hour') RETURNING id`, acme.ID)
	cos, err := svc.Companies(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]Company{}
	for _, c := range cos {
		got[c.Name] = c
	}
	if a := got["Acme"]; a.Tickets != 2 || a.OpenTickets != 1 || a.LastActivity == nil || a.LastActivity.Before(time.Now()) {
		t.Fatalf("acme counts: %d/%d %v", a.Tickets, a.OpenTickets, a.LastActivity)
	}
	if g := got["Globex"]; g.Tickets != 0 || g.OpenTickets != 0 || g.LastActivity != nil {
		t.Fatalf("globex (only a spam ticket): %d/%d %v", g.Tickets, g.OpenTickets, g.LastActivity)
	}
	if c, _ := svc.Company(ctx, acme.ID); c.Tickets != 2 || c.OpenTickets != 1 {
		t.Fatalf("one company: %d/%d", c.Tickets, c.OpenTickets)
	}

	// Removing a domain unlinks tickets (they follow the domains) but keeps
	// contacts where they are.
	if _, err := svc.SaveCompany(ctx, acme.ID, CompanyInput{Domains: &[]string{"acme.io"}}); err != nil {
		t.Fatal(err)
	}
	if got := list(acme.ID); len(got) != 1 || !got[byDomain] {
		t.Fatalf("after removing acme.co.uk: %v", got)
	}
	if c, _ := svc.ContactByEmail(ctx, "pat@acme.co.uk"); c.CompanyID == nil || *c.CompanyID != acme.ID {
		t.Fatal("pat lost the company")
	}
	if c, _ := svc.SaveCompany(ctx, acme.ID, CompanyInput{Domains: &[]string{}}); len(c.Domains) != 0 || c.Domain != "" {
		t.Fatalf("clear: %+v", c)
	}
	// Deleting a company frees its domains.
	if err := svc.DeleteCompany(ctx, globex.ID); err != nil && !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
}

func TestOrgDomain(t *testing.T) {
	for in, want := range map[string]string{"email.openai.com": "openai.com", "acme.io": "acme.io", "mail.acme.co.uk": "acme.co.uk", "acme.co.uk": "acme.co.uk",
		"a.b.example.in": "example.in", "x.gov.in": "x.gov.in", "localhost": "localhost", "Mail.Acme.COM.": "acme.com"} {
		if got := orgDomain(in); got != want {
			t.Errorf("orgDomain(%q) = %q, want %q", in, got, want)
		}
	}
}
