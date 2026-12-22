package kb

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// A page made for a company is linked to it in the same step, starts from the
// company profile template, and needs Contacts access and a real company.
func TestCompanyPage(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "kb_company")
	svc := &Service{DB: pool, Tickets: fakeTickets{}, Now: func() time.Time { return time.Date(2026, 12, 22, 9, 0, 0, 0, time.UTC) }}
	spaces, err := svc.Spaces(ctx)
	if err != nil {
		t.Fatal(err)
	}
	notes := spaces[0].ID
	var cid int64
	if err := pool.QueryRow(ctx, `INSERT INTO companies (name) VALUES ('Acme Robotics') RETURNING id`).Scan(&cid); err != nil {
		t.Fatal(err)
	}
	links := func() (n int) {
		pool.QueryRow(ctx, `SELECT count(*) FROM links WHERE src_type='company' AND src_id=$1 AND dst_type='page'`, cid).Scan(&n)
		return
	}

	p, err := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Acme Robotics"), Template: "company", CompanyID: &cid})
	if err != nil {
		t.Fatal(err)
	}
	if links() != 1 || !strings.Contains(p.Body, "## What they need") || !strings.Contains(p.Body, "# Acme Robotics") || !strings.Contains(p.Body, "2026-12-22") {
		t.Fatalf("company page: links=%d body=%q", links(), p.Body)
	}
	var logged int
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='company' AND entity_id=$1 AND action='linked'`, cid).Scan(&logged)
	if logged != 1 {
		t.Fatalf("link not in the company's history: %d", logged)
	}

	// Nothing is made when the company is wrong or out of reach.
	before := 0
	pool.QueryRow(ctx, `SELECT count(*) FROM pages`).Scan(&before)
	missing := cid + 99
	if _, err := svc.CreatePage(ctx, PageInput{SpaceID: &notes, Title: sp("Ghost"), CompanyID: &missing}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("missing company: %v", err)
	}
	noContacts := access.With(ctx, &access.Scope{Modules: []string{"kb"}})
	if _, err := svc.CreatePage(noContacts, PageInput{SpaceID: &notes, Title: sp("Hidden"), CompanyID: &cid}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("without contacts: %v", err)
	}
	after := 0
	pool.QueryRow(ctx, `SELECT count(*) FROM pages`).Scan(&after)
	if after != before || links() != 1 {
		t.Fatalf("a refused page was kept: %d → %d pages, %d links", before, after, links())
	}
}
