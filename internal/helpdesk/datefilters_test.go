package helpdesk

import (
	"context"
	"net/url"
	"slices"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestParseDay(t *testing.T) {
	ist, _ := time.LoadLocation("Asia/Kolkata")
	// 20:00 UTC on Dec 17 is already Dec 18 in India.
	now := time.Date(2026, 12, 17, 20, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		in   string
		want string
		ok   bool
	}{
		{"2026-01-31", "2026-01-31", true}, {"today", "2026-12-18", true}, {"-6d", "2026-12-12", true},
		{"+1d", "2026-12-19", true}, {" 1d", "2026-12-19", true}, {"+14d", "2027-01-01", true}, {"-0d", "2026-12-18", true},
		{"", "", false}, {"yesterday", "", false}, {"-d", "", false}, {"+3w", "", false}, {"-99999d", "", false}, {"2026-13-01", "", false},
	} {
		got, ok := parseDay(c.in, ist, now)
		if ok != c.ok || (ok && (got.Format("2006-01-02") != c.want || got.Hour() != 0 || got.Location() != ist)) {
			t.Errorf("%q: got %v %v, want %q %v", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestDateFilters(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_datefilters")
	svc := &Service{DB: pool, Now: time.Now}
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	mb := one(`INSERT INTO mailboxes (email, username, display_name, password_enc) VALUES ('support@acme.io', 'support@acme.io', 'Support', '\x00') RETURNING id`)
	// days(n): n days from now, at noon UTC, so day boundaries are clear.
	day := func(n int) time.Time {
		d := time.Now().UTC().AddDate(0, 0, n)
		return time.Date(d.Year(), d.Month(), d.Day(), 12, 0, 0, 0, time.UTC)
	}
	ticket := func(subject string, active time.Time) int64 {
		return one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, created_at, last_message_at)
			VALUES ($1, $2, 'x@cust.io', '', 'open', $3, $3) RETURNING id`, mb, subject, active)
	}
	fresh, old, ancient := ticket("Fresh", day(0)), ticket("Old", day(-10)), ticket("Ancient", day(-40))
	// Resolutions: the log says when; reopened tickets drop out.
	resolve := func(id int64, at time.Time) {
		pool.Exec(ctx, `UPDATE tickets SET status='resolved' WHERE id=$1`, id)
		pool.Exec(ctx, `UPDATE ticket_status_log SET at=$2 WHERE ticket_id=$1 AND to_status='resolved'`, id, at)
	}
	resolve(old, day(-3))
	resolve(ancient, day(-30))
	reopened := ticket("Reopened", day(-2))
	resolve(reopened, day(-2))
	pool.Exec(ctx, `UPDATE tickets SET status='open' WHERE id=$1`, reopened)
	// Closing a resolved ticket keeps its resolution time.
	pool.Exec(ctx, `UPDATE tickets SET status='closed' WHERE id=$1`, old)
	pool.Exec(ctx, `UPDATE tickets SET due_at=$2 WHERE id=$1`, fresh, day(1))
	pool.Exec(ctx, `UPDATE tickets SET due_at=$2 WHERE id=$1`, reopened, day(5))

	got := func(params string) []int64 {
		t.Helper()
		v, _ := url.ParseQuery("view=all&tz=UTC&" + params)
		f := filterFromValues(v)
		f.Limit = 50
		res, err := svc.ListTickets(ctx, f)
		if err != nil {
			t.Fatal(err)
		}
		var ids []int64
		for _, x := range res.Items {
			ids = append(ids, x.ID)
		}
		slices.Sort(ids)
		n, err := svc.CountTickets(ctx, f)
		if err != nil || n != len(ids) {
			t.Fatalf("%s: count %d vs list %d (%v)", params, n, len(ids), err)
		}
		return ids
	}
	want := func(params string, ids ...int64) {
		t.Helper()
		slices.Sort(ids)
		if g := got(params); !slices.Equal(g, ids) {
			t.Errorf("%s: got %v, want %v", params, g, ids)
		}
	}
	want("active_from=-6d", fresh, reopened)
	want("active_from=-14d&active_to=-7d", old)
	want("resolved_from=-6d", old) // reopened is no longer resolved
	want("resolved_from=-60d&resolved_to=-20d", ancient)
	want("resolved_to=today", old, ancient)
	want("due_from=+1d&due_to=+1d", fresh)
	want("due_from=today&due_to=+6d", fresh, reopened)
	want("due_to=-1d")
	want("from=-6d&active_from=-6d&due_from=+1d", fresh, reopened)
	// Absolute dates still work; junk is ignored.
	want("active_from="+day(-10).Format("2006-01-02")+"&active_to="+day(-10).Format("2006-01-02"), old)
	want("resolved_from=lately", fresh, old, ancient, reopened)

	// Saved views keep the new keys.
	p := cleanParams(map[string]string{"due_from": "today", "resolved_to": "-1d", "active_from": "-6d", "company": "3", "auto": "hide", "bogus": "x"})
	if len(p) != 5 || p["bogus"] != "" {
		t.Fatalf("view params %v", p)
	}
}
