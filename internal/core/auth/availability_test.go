package auth

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestAvailabilityAndPrefs(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "auth_availability")
	clock := time.Now().UTC().Truncate(time.Second)
	s := &Service{DB: pool, Now: func() time.Time { return clock }}
	mk := func(email, role string) *Session {
		var id int64
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules) VALUES ($1,'x',$1,$2,'{tickets}') RETURNING id`, email, role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return &Session{UserID: id, User: User{ID: id, Role: role}}
	}
	admin, asha, ravi := mk("a@x.io", RoleAdmin), mk("asha@x.io", RoleAgent), mk("ravi@x.io", RoleAgent)

	soon := clock.Add(2 * time.Hour)
	if err := s.SetAvailability(ctx, asha, asha.UserID, true, &soon, "Dentist"); err != nil {
		t.Fatal(err)
	}
	a, _ := s.GetAgent(ctx, asha.UserID)
	if !a.Away || a.AwayUntil == nil || a.AwayNote != "Dentist" {
		t.Fatalf("away: %+v", a)
	}
	past, far := clock.Add(-time.Minute), clock.AddDate(0, 4, 0)
	for _, u := range []*time.Time{&past, &far} {
		if err := s.SetAvailability(ctx, asha, asha.UserID, true, u, ""); err == nil {
			t.Fatalf("accepted until %v", u)
		}
	}
	if err := s.SetAvailability(ctx, ravi, asha.UserID, false, nil, ""); err == nil {
		t.Fatal("an agent changed someone else's availability")
	}
	if err := s.SetAvailability(ctx, admin, asha.UserID, false, nil, "ignored"); err != nil {
		t.Fatal(err)
	}
	if a, _ = s.GetAgent(ctx, asha.UserID); a.Away || a.AwayNote != "" {
		t.Fatalf("back: %+v", a)
	}
	// An away time in the past reads as available.
	pool.Exec(ctx, `UPDATE users SET away=true, away_until=now() - interval '1 minute' WHERE id=$1`, ravi.UserID)
	if a, _ = s.GetAgent(ctx, ravi.UserID); a.Away {
		t.Fatal("elapsed away time still away")
	}

	// Preferences: unknown keys refused; stored in full.
	if err := s.UpdateProfile(ctx, asha, ProfilePatch{NotifyPrefs: map[string]map[string]bool{"nope": {"app": true}}}); err == nil {
		t.Fatal("unknown event accepted")
	}
	if err := s.UpdateProfile(ctx, asha, ProfilePatch{NotifyPrefs: map[string]map[string]bool{"mention": {"sms": true}}}); err == nil {
		t.Fatal("unknown channel accepted")
	}
	if err := s.UpdateProfile(ctx, asha, ProfilePatch{NotifyPrefs: map[string]map[string]bool{"ticket_new": {"email": true}}}); err != nil {
		t.Fatal(err)
	}
	var stored map[string]map[string]bool
	pool.QueryRow(ctx, `SELECT notify_prefs FROM users WHERE id=$1`, asha.UserID).Scan(&stored)
	if !stored["ticket_new"]["email"] || !stored["ticket_new"]["app"] || !stored["assigned"]["email"] || len(stored) != len(notify.Events) {
		t.Fatalf("stored prefs: %v", stored)
	}
}

func TestProfileSignature(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "auth_signature")
	s := &Service{DB: pool, Now: time.Now}
	var id int64
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules) VALUES ('asha@x.io','x','Asha','agent','{tickets}') RETURNING id`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	me := &Session{UserID: id, User: User{ID: id, Role: RoleAgent}}
	sig := "  Asha Rao\r\nBilling lead  "
	if err := s.UpdateProfile(ctx, me, ProfilePatch{Signature: &sig}); err != nil {
		t.Fatal(err)
	}
	// Saving the same text again records nothing new.
	if err := s.UpdateProfile(ctx, me, ProfilePatch{Signature: &sig}); err != nil {
		t.Fatal(err)
	}
	var got string
	var n int
	pool.QueryRow(ctx, `SELECT signature FROM users WHERE id=$1`, id).Scan(&got)
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='user' AND entity_id=$1 AND action='signature'`, id).Scan(&n)
	if got != "Asha Rao\nBilling lead" || n != 1 {
		t.Fatalf("signature %q, %d history rows", got, n)
	}
	long := strings.Repeat("é", MaxSignature+1)
	if err := s.UpdateProfile(ctx, me, ProfilePatch{Signature: &long}); err == nil {
		t.Fatal("accepted a 2,001-character signature")
	}
}
