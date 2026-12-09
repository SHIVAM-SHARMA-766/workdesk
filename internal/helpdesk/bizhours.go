package helpdesk

import (
	"fmt"
	"time"
)

// DaySpan is one weekday's working window in minutes after local midnight
// (End may be 1440 for "until midnight"). Closed days have Open=false.
type DaySpan struct {
	Open  bool `json:"open"`
	Start int  `json:"start"`
	End   int  `json:"end"`
}

// Holiday is a closed day in a calendar.
type Holiday struct {
	Date string `json:"date"` // YYYY-MM-DD in the calendar's time zone
	Name string `json:"name"`
}

// Calendar says when SLA clocks run: around the clock, or on working hours
// in a time zone minus holidays. Week is indexed by time.Weekday (0=Sunday).
type Calendar struct {
	ID        int64      `json:"id"`
	Name      string     `json:"name"`
	TimeZone  string     `json:"time_zone"`
	AllDay    bool       `json:"all_day"` // 24×7: holidays and hours are ignored
	Week      [7]DaySpan `json:"week"`
	Holidays  []Holiday  `json:"holidays"`
	IsDefault bool       `json:"is_default"`
	Policies  int        `json:"policies"` // SLA policies using it
}

func (c *Calendar) loc() *time.Location {
	if l, err := time.LoadLocation(c.TimeZone); err == nil {
		return l
	}
	return time.UTC
}

func (c *Calendar) holiday(day time.Time) bool {
	d := day.Format("2006-01-02")
	for _, h := range c.Holidays {
		if h.Date == d {
			return true
		}
	}
	return false
}

// window returns the working window of the local day that contains t, or
// ok=false when that day is closed.
func (c *Calendar) window(t time.Time) (from, to time.Time, ok bool) {
	y, m, d := t.Date()
	day := time.Date(y, m, d, 0, 0, 0, 0, t.Location())
	s := c.Week[day.Weekday()]
	if !s.Open || s.End <= s.Start || c.holiday(day) {
		return time.Time{}, time.Time{}, false
	}
	// time.Date normalises minute overflow, and handles DST shifts within the day.
	return time.Date(y, m, d, 0, s.Start, 0, 0, t.Location()), time.Date(y, m, d, 0, s.End, 0, 0, t.Location()), true
}

func nextMidnight(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d+1, 0, 0, 0, 0, t.Location())
}

// maxScanDays bounds every walk through the calendar (a calendar with no
// working day is refused when saved; this is the safety net).
const maxScanDays = 3700

// Add returns the moment `minutes` of working time after t.
func (c *Calendar) Add(t time.Time, minutes int) time.Time {
	if minutes <= 0 {
		return t
	}
	if c.AllDay {
		return t.Add(time.Duration(minutes) * time.Minute)
	}
	cur := t.In(c.loc())
	left := time.Duration(minutes) * time.Minute
	for i := 0; i < maxScanDays; i++ {
		if from, to, ok := c.window(cur); ok {
			if cur.Before(from) {
				cur = from
			}
			if cur.Before(to) {
				if avail := to.Sub(cur); left <= avail {
					return cur.Add(left).In(t.Location())
				} else {
					left -= avail
				}
			}
		}
		cur = nextMidnight(cur)
	}
	return cur.In(t.Location())
}

// Between counts the working minutes from a to b (0 when b is not after a).
func (c *Calendar) Between(a, b time.Time) int {
	if !b.After(a) {
		return 0
	}
	if c.AllDay {
		return int(b.Sub(a) / time.Minute)
	}
	l := c.loc()
	cur, end := a.In(l), b.In(l)
	var total time.Duration
	for i := 0; i < maxScanDays && cur.Before(end); i++ {
		if from, to, ok := c.window(cur); ok {
			s, e := from, to
			if cur.After(s) {
				s = cur
			}
			if end.Before(e) {
				e = end
			}
			if e.After(s) {
				total += e.Sub(s)
			}
		}
		cur = nextMidnight(cur)
	}
	return int(total / time.Minute)
}

// Working reports whether t falls in working time.
func (c *Calendar) Working(t time.Time) bool {
	if c.AllDay {
		return true
	}
	from, to, ok := c.window(t.In(c.loc()))
	lt := t.In(c.loc())
	return ok && !lt.Before(from) && lt.Before(to)
}

// validate checks a calendar before it is saved.
func (c *Calendar) validate() error {
	if c.Name == "" || len([]rune(c.Name)) > 60 {
		return fieldErr("Name must be 1–60 characters.")
	}
	if _, err := time.LoadLocation(c.TimeZone); err != nil || c.TimeZone == "" {
		return fieldErr("Pick a valid time zone.")
	}
	if c.AllDay {
		return nil
	}
	open := false
	for i, s := range c.Week {
		if !s.Open {
			continue
		}
		open = true
		if s.Start < 0 || s.End > 1440 || s.End <= s.Start {
			return fieldErr(fmt.Sprintf("%s: the end time must be after the start time.", time.Weekday(i)))
		}
	}
	if !open {
		return fieldErr("Open at least one day of the week.")
	}
	seen := map[string]bool{}
	for _, h := range c.Holidays {
		if _, err := time.Parse("2006-01-02", h.Date); err != nil {
			return fieldErr("Holiday dates must be YYYY-MM-DD.")
		}
		if seen[h.Date] {
			return fieldErr("The holiday on " + h.Date + " is listed twice.")
		}
		seen[h.Date] = true
		if len([]rune(h.Name)) > 80 {
			return fieldErr("Holiday names must be at most 80 characters.")
		}
	}
	if len(c.Holidays) > 400 {
		return fieldErr("At most 400 holidays per calendar.")
	}
	return nil
}
