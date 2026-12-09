package helpdesk

import (
	"testing"
	"time"
)

func office(tz string) *Calendar {
	c := &Calendar{Name: "Office", TimeZone: tz}
	for d := time.Monday; d <= time.Friday; d++ {
		c.Week[d] = DaySpan{Open: true, Start: 9 * 60, End: 18 * 60}
	}
	return c
}

func at(t *testing.T, tz, s string) time.Time {
	t.Helper()
	l, _ := time.LoadLocation(tz)
	v, err := time.ParseInLocation("2006-01-02 15:04", s, l)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestCalendarAdd(t *testing.T) {
	const ist = "Asia/Kolkata"
	c := office(ist)
	cases := []struct {
		from string
		mins int
		want string
	}{
		{"2026-12-07 10:00", 60, "2026-12-07 11:00"},         // Monday inside hours
		{"2026-12-07 17:30", 60, "2026-12-08 09:30"},         // runs over into Tuesday
		{"2026-12-07 07:00", 30, "2026-12-07 09:30"},         // before opening: clock starts at 9
		{"2026-12-07 20:00", 30, "2026-12-08 09:30"},         // after closing
		{"2026-12-11 17:00", 120, "2026-12-14 10:00"},        // Friday → Monday
		{"2026-12-12 11:00", 60, "2026-12-14 10:00"},         // Saturday start
		{"2026-12-07 09:00", 9 * 60, "2026-12-07 18:00"},     // exactly one day
		{"2026-12-07 09:00", 9*60 + 1, "2026-12-08 09:01"},   // one minute more
		{"2026-12-07 09:00", 5 * 9 * 60, "2026-12-11 18:00"}, // a working week
		{"2026-12-07 10:00", 0, "2026-12-07 10:00"},
	}
	for _, tc := range cases {
		got := c.Add(at(t, ist, tc.from), tc.mins)
		if want := at(t, ist, tc.want); !got.Equal(want) {
			t.Errorf("Add(%s, %d) = %s, want %s", tc.from, tc.mins, got.In(c.loc()).Format("2006-01-02 15:04"), tc.want)
		}
	}
	// Holidays are skipped.
	c.Holidays = []Holiday{{Date: "2026-12-08", Name: "Office day off"}}
	if got, want := c.Add(at(t, ist, "2026-12-07 17:00"), 120), at(t, ist, "2026-12-09 10:00"); !got.Equal(want) {
		t.Errorf("holiday: got %s", got.In(c.loc()))
	}
	// The result keeps the caller's location.
	utc := at(t, "UTC", "2026-12-07 04:30") // 10:00 IST
	if got := c.Add(utc, 60); got.Location() != time.UTC || !got.Equal(at(t, "UTC", "2026-12-07 05:30")) {
		t.Errorf("location: %s", got)
	}
	// 24×7 is plain clock time, holidays ignored.
	all := &Calendar{Name: "24x7", TimeZone: ist, AllDay: true, Holidays: c.Holidays}
	if got := all.Add(at(t, ist, "2026-12-07 23:00"), 120); !got.Equal(at(t, ist, "2026-12-08 01:00")) {
		t.Errorf("24x7: %s", got)
	}
	// Until midnight works.
	late := &Calendar{Name: "Late", TimeZone: ist}
	late.Week[time.Monday] = DaySpan{Open: true, Start: 20 * 60, End: 1440}
	late.Week[time.Tuesday] = DaySpan{Open: true, Start: 0, End: 60}
	if got := late.Add(at(t, ist, "2026-12-07 23:30"), 60); !got.Equal(at(t, ist, "2026-12-08 00:30")) {
		t.Errorf("midnight: %s", got.In(late.loc()))
	}
}

func TestCalendarDST(t *testing.T) {
	// New York springs forward on 8 Mar 2026 (Sunday) and falls back on 1 Nov.
	ny := "America/New_York"
	c := office(ny)
	if got := c.Add(at(t, ny, "2026-03-06 17:00"), 120); !got.Equal(at(t, ny, "2026-03-09 10:00")) {
		t.Errorf("spring: %s", got.In(c.loc()))
	}
	all := &Calendar{Name: "24x7", TimeZone: ny, AllDay: true}
	// Over the spring-forward night, 24 clock hours land at 01:00 local the next day.
	if got := all.Add(at(t, ny, "2026-03-08 00:00"), 24*60); !got.Equal(at(t, ny, "2026-03-09 01:00")) {
		t.Errorf("24x7 over DST: %s", got.In(c.loc()))
	}
	// A shop open around 02:00 on the spring-forward day still counts real minutes.
	night := &Calendar{Name: "Night", TimeZone: ny}
	night.Week[time.Sunday] = DaySpan{Open: true, Start: 60, End: 4 * 60}
	got := night.Between(at(t, ny, "2026-03-08 00:00"), at(t, ny, "2026-03-08 06:00"))
	if got != 120 { // 01:00–04:00 local is only two real hours that night
		t.Errorf("dst between: %d", got)
	}
}

func TestCalendarBetweenAndWorking(t *testing.T) {
	const ist = "Asia/Kolkata"
	c := office(ist)
	c.Holidays = []Holiday{{Date: "2026-12-09"}}
	cases := []struct {
		a, b string
		want int
	}{
		{"2026-12-07 10:00", "2026-12-07 11:30", 90},
		{"2026-12-07 17:00", "2026-12-08 10:00", 120},
		{"2026-12-11 17:00", "2026-12-14 10:00", 120}, // weekend not counted
		{"2026-12-08 17:00", "2026-12-10 10:00", 120}, // holiday not counted
		{"2026-12-07 11:00", "2026-12-07 10:00", 0},
		{"2026-12-12 10:00", "2026-12-13 23:00", 0},
	}
	for _, tc := range cases {
		if got := c.Between(at(t, ist, tc.a), at(t, ist, tc.b)); got != tc.want {
			t.Errorf("Between(%s, %s) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
	// Add and Between agree.
	start := at(t, ist, "2026-12-04 16:20")
	for _, m := range []int{1, 59, 300, 541, 2000, 9999} {
		if got := c.Between(start, c.Add(start, m)); got != m {
			t.Errorf("Between(Add(%d)) = %d", m, got)
		}
	}
	if !c.Working(at(t, ist, "2026-12-07 09:00")) || c.Working(at(t, ist, "2026-12-07 18:00")) || c.Working(at(t, ist, "2026-12-09 11:00")) {
		t.Error("Working")
	}
}

func TestCalendarValidate(t *testing.T) {
	ok := office("Asia/Kolkata")
	if err := ok.validate(); err != nil {
		t.Fatal(err)
	}
	bad := []*Calendar{
		{Name: "", TimeZone: "UTC", AllDay: true},
		{Name: "X", TimeZone: "Mars/Olympus", AllDay: true},
		{Name: "X", TimeZone: "UTC"},
	}
	inverted := office("UTC")
	inverted.Week[time.Monday] = DaySpan{Open: true, Start: 600, End: 540}
	dupe := office("UTC")
	dupe.Holidays = []Holiday{{Date: "2026-12-25"}, {Date: "2026-12-25"}}
	baddate := office("UTC")
	baddate.Holidays = []Holiday{{Date: "25/12/2026"}}
	for _, c := range append(bad, inverted, dupe, baddate) {
		if c.validate() == nil {
			t.Errorf("accepted %+v", c)
		}
	}
}
