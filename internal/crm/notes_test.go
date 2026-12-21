package crm

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Customer notes: a contact's and company's notes record who changed them
// last; logged entries record who logged them and can be edited.
func TestCustomerNotes(t *testing.T) {
	pool := testdb.New(t, "crm_notes")
	clock := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	svc := &Service{DB: pool, Files: &files.Store{Dir: t.TempDir()}, Mail: fakeMail{}, Now: func() time.Time { return clock }}
	bg := context.Background()
	var uid int64
	if err := pool.QueryRow(bg, `INSERT INTO users (email, name, password_hash, role) VALUES ('meera@desk.test', 'Meera', 'x', 'admin') RETURNING id`).Scan(&uid); err != nil {
		t.Fatal(err)
	}
	ctx := auth.WithSession(bg, &auth.Session{UserID: uid})

	// A new contact without notes has no stamp; with notes, it is stamped.
	c, err := svc.SaveContact(ctx, 0, ContactInput{Name: sp("Asha"), Emails: &[]string{"asha@notes.test"}})
	if err != nil {
		t.Fatal(err)
	}
	if c.NotesUpdatedAt != nil || c.NotesUpdatedBy != "" {
		t.Fatalf("stamp without notes: %+v", c.NoteMeta)
	}
	if c, err = svc.SaveContact(ctx, c.ID, ContactInput{Notes: sp("Prefers phone calls")}); err != nil {
		t.Fatal(err)
	}
	if c.Notes != "Prefers phone calls" || c.NotesUpdatedAt == nil || c.NotesUpdatedBy != "Meera" {
		t.Fatalf("notes not stamped: %+v", c)
	}
	// Another field changing keeps the stamp; unchanged notes keep it too.
	if _, err := pool.Exec(bg, `UPDATE contacts SET notes_updated_at = now() - interval '3 days' WHERE id=$1`, c.ID); err != nil {
		t.Fatal(err)
	}
	old := c.NotesUpdatedAt
	if c, err = svc.SaveContact(bg, c.ID, ContactInput{Title: sp("CTO"), Notes: sp("Prefers phone calls")}); err != nil {
		t.Fatal(err)
	}
	if c.NotesUpdatedAt == nil || !c.NotesUpdatedAt.Before(*old) || c.NotesUpdatedBy != "Meera" {
		t.Fatalf("stamp moved without a notes change: %+v", c.NoteMeta)
	}
	// By-email lookups (the ticket sidebar) carry notes and stamp.
	byEmail, err := svc.ContactByEmail(bg, "ASHA@notes.test")
	if err != nil || byEmail.Notes != "Prefers phone calls" || byEmail.NotesUpdatedBy != "Meera" {
		t.Fatalf("by email: %+v %v", byEmail, err)
	}

	// Company notes the same way.
	co, err := svc.SaveCompany(ctx, 0, CompanyInput{Name: sp("Notes Inc"), Notes: sp("Annual contract, renews in March")})
	if err != nil {
		t.Fatal(err)
	}
	if co.NotesUpdatedAt == nil || co.NotesUpdatedBy != "Meera" {
		t.Fatalf("company notes not stamped: %+v", co.NoteMeta)
	}
	if co, err = svc.SaveCompany(ctx, co.ID, CompanyInput{Notes: sp("")}); err != nil || co.Notes != "" || co.NotesUpdatedAt == nil {
		t.Fatalf("clearing notes: %+v %v", co, err)
	}

	// Logged entries: author, edit, edited stamp.
	it, err := svc.AddInteraction(ctx, InteractionInput{ContactID: &c.ID, Kind: "call", Body: "Called about renewal"})
	if err != nil {
		t.Fatal(err)
	}
	if it.UpdatedAt != nil {
		t.Fatal("new entry marked edited")
	}
	h, err := svc.ContactHistory(bg, c.ID, HistoryQuery{})
	if err != nil || len(h.Items) != 1 || h.Items[0].By != "Meera" || h.Items[0].Edited != nil {
		t.Fatalf("history author: %+v %v", h, err)
	}
	// Saving the same text is not an edit.
	if it, err = svc.EditInteraction(bg, it.ID, InteractionEdit{Body: sp("Called about renewal")}); err != nil || it.UpdatedAt != nil {
		t.Fatalf("no-op edit: %+v %v", it, err)
	}
	if it, err = svc.EditInteraction(bg, it.ID, InteractionEdit{Kind: sp("meeting"), Body: sp("  Met about renewal ")}); err != nil {
		t.Fatal(err)
	}
	if it.Kind != "meeting" || it.Body != "Met about renewal" || it.UpdatedAt == nil {
		t.Fatalf("edit: %+v", it)
	}
	if h, _ = svc.ContactHistory(bg, c.ID, HistoryQuery{}); h.Items[0].Edited == nil || h.Items[0].Body != "Met about renewal" {
		t.Fatalf("history after edit: %+v", h.Items[0])
	}
	for _, bad := range []InteractionEdit{{Body: sp("   ")}, {Kind: sp("fax")}} {
		if _, err := svc.EditInteraction(bg, it.ID, bad); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%+v: want invalid, got %v", bad, err)
		}
	}
	if _, err := svc.EditInteraction(bg, 999999, InteractionEdit{Body: sp("x")}); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("missing entry: %v", err)
	}

	// A removed person leaves the entries and notes, without a name.
	if _, err := pool.Exec(bg, `DELETE FROM users WHERE id=$1`, uid); err != nil {
		t.Fatal(err)
	}
	if c, _ = svc.Contact(bg, c.ID); c.NotesUpdatedBy != "" || c.Notes == "" {
		t.Fatalf("after removing the author: %+v", c)
	}
}
