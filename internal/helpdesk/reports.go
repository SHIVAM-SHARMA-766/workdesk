package helpdesk

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
)

// Reports answer "how is support doing" for a date range and the same
// filters as the ticket list (so every number can open the matching
// tickets). Definitions, used everywhere:
//
//   - Created: tickets whose created_at falls in the range.
//   - First response: from the customer's first message to the first reply
//     sent to them (notices and auto-acknowledgements do not count), for
//     tickets the customer started. Clock time, in minutes.
//   - Resolved: tickets that moved into resolved or closed in the range (the
//     last such move counts once); resolution time is from created_at.
//   - Reopened: moves from resolved/closed back to new/open/pending/snoozed.
//   - SLA met/missed: tickets created in the range that had a policy, by the
//     breach flags the SLA engine keeps.
//
// Spam is always left out; automated mail (newsletters, alerts) is left out
// unless asked for.

const reportMaxDays = 731

// ReportFilter is a ticket-list filter plus a date range in a time zone.
type ReportFilter struct {
	ListFilter
	From, To  time.Time // [From, To)
	TZ        string    // the browser's zone name (Go)
	pgTZ      string    // the same zone as Postgres knows it (see prepareReport)
	Grain     string    // day | week | month
	Automated bool
}

// reportFilterFromValues reads ?from=&to= (dates, inclusive, in ?tz=), the
// ticket-list filter keys, ?automated=1 and ?grain=.
func reportFilterFromValues(q url.Values) (ReportFilter, error) {
	loc := locFrom(q)
	f := ReportFilter{TZ: loc.String(), Automated: q.Get("automated") == "1"}
	lf := filterFromValues(q)
	f.ListFilter = ListFilter{
		View: "all", MailboxIDs: lf.MailboxIDs, TagIDs: lf.TagIDs, ProjectIDs: lf.ProjectIDs, GroupIDs: lf.GroupIDs,
		Priorities: lf.Priorities, Assignees: lf.Assignees, Fields: lf.Fields, Teams: lf.Teams, Categories: lf.Categories,
	}
	today := time.Now().In(loc)
	today = time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, loc)
	day := func(k string, def time.Time) (time.Time, error) {
		v := q.Get(k)
		if v == "" {
			return def, nil
		}
		t, err := time.ParseInLocation("2006-01-02", v, loc)
		if err != nil {
			return time.Time{}, badRequest("Dates look like 2026-12-31.")
		}
		return t, nil
	}
	to, err := day("to", today)
	if err != nil {
		return f, err
	}
	from, err := day("from", to.AddDate(0, 0, -29))
	if err != nil {
		return f, err
	}
	if from.After(to) {
		return f, badRequest("The start date is after the end date.")
	}
	f.From, f.To = from, to.AddDate(0, 0, 1)
	days := int(f.To.Sub(f.From).Hours()/24 + 0.5)
	if days > reportMaxDays {
		return f, badRequest("Pick a range of two years or less.")
	}
	switch g := q.Get("grain"); {
	case g == "day" && days <= 400, g == "week", g == "month":
		f.Grain = g
	case days <= 62:
		f.Grain = "day"
	case days <= 210:
		f.Grain = "week"
	default:
		f.Grain = "month"
	}
	return f, nil
}

// locFrom reads ?tz= (an IANA name such as Asia/Kolkata); the server's own
// zone is the fallback, named so Postgres understands it.
func locFrom(q url.Values) *time.Location {
	if tz := q.Get("tz"); tz != "" && tz != "Local" {
		if loc, err := time.LoadLocation(tz); err == nil {
			return loc
		}
	}
	if time.Local.String() != "Local" {
		return time.Local
	}
	return time.UTC
}

// zoneRenames maps old zone names browsers still report to current ones.
var zoneRenames = map[string]string{
	"Asia/Calcutta": "Asia/Kolkata", "Asia/Saigon": "Asia/Ho_Chi_Minh", "Asia/Katmandu": "Asia/Kathmandu",
	"Asia/Rangoon": "Asia/Yangon", "Europe/Kiev": "Europe/Kyiv", "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
	"Asia/Dacca": "Asia/Dhaka", "Asia/Ulan_Bator": "Asia/Ulaanbaatar", "Pacific/Truk": "Pacific/Chuuk",
	"US/Eastern": "America/New_York", "US/Central": "America/Chicago", "US/Mountain": "America/Denver", "US/Pacific": "America/Los_Angeles",
}

// pgZone names the zone so Postgres understands it: as given, by its
// current name, or failing both as the fixed offset it has at `at`.
func (s *Service) pgZone(ctx context.Context, tz string, at time.Time) string {
	known := func(name string) bool {
		var ok bool
		_ = s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = $1)`, name).Scan(&ok)
		return ok
	}
	if known(tz) {
		return tz
	}
	if n, ok := zoneRenames[tz]; ok && known(n) {
		return n
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return "UTC"
	}
	_, off := at.In(loc).Zone()
	return posixOffset(off)
}

// posixOffset writes a fixed offset the POSIX way Postgres reads it
// ("<+0530>-05:30" is 5h30 east of UTC: POSIX signs are reversed).
func posixOffset(sec int) string {
	sign, rev := "+", "-"
	if sec < 0 {
		sign, rev, sec = "-", "+", -sec
	}
	hm := fmt.Sprintf("%02d%02d", sec/3600, sec%3600/60)
	return fmt.Sprintf("<%s%s>%s%02d:%02d", sign, hm, rev, sec/3600, sec%3600/60)
}

// previous is the range of the same length just before this one.
func (f ReportFilter) previous() (time.Time, time.Time) {
	days := int(f.To.Sub(f.From).Hours()/24 + 0.5)
	return f.From.AddDate(0, 0, -days), f.From
}

// rq is one prepared report query: the shared CTEs for a period and the
// placeholders of its period, zone and grain.
type rq struct {
	head        string
	args        []any
	F, T, TZ, G string
}

const baseCols = `t.id, t.mailbox_id, t.subject, t.requester_email, t.requester_name, t.status, t.priority, t.created_at,
	t.project_id, t.group_id, t.assignee_id, t.fields, t.sla_policy_id, t.first_responded_at, t.response_breached,
	t.resolution_breached, t.sla_due_at, t.resolution_due`

const openSet = `('new','open','pending','snoozed')`

// prepare resolves the caller's scope and field filters once.
func (s *Service) prepareReport(ctx context.Context, f *ReportFilter) error {
	f.pgTZ = s.pgZone(ctx, f.TZ, f.From)
	f.Scope, f.Scoped = access.LimitFor(ctx, access.Tickets)
	f.Me = access.User(ctx)
	return s.resolveFieldFilters(ctx, &f.ListFilter)
}

// query builds the CTEs for [from, to):
//
//	base         filtered tickets (any date)
//	created      base tickets created in the period, with first response
//	resolutions  last move to resolved/closed per ticket in the period
//	reopens      moves back out of resolved/closed in the period
//	sent         replies and notes written in the period
//	buckets      the period's day/week/month starts (local time)
func (f ReportFilter) query(from, to time.Time) *rq {
	args, arg := argList()
	conds := filterSQL(f.ListFilter, arg)
	// A merged ticket's conversation counts once, in the ticket it went into.
	conds = append(conds, "t.merged_into_id IS NULL")
	if !f.Automated {
		conds = append(conds, "NOT t.automated")
	}
	q := &rq{}
	tz := f.pgTZ
	if tz == "" {
		tz = f.TZ
	}
	q.F, q.T, q.TZ, q.G = arg(from), arg(to), arg(tz)+"::text", arg(f.Grain)+"::text"
	q.head = `WITH base AS MATERIALIZED (SELECT ` + baseCols + ` FROM tickets t WHERE ` + strings.Join(conds, " AND ") + `),
	created AS MATERIALIZED (
		SELECT b.*, fi.direction = 'in' AS from_customer,
			extract(epoch FROM fo.sent_at - fi.sent_at) / 60 AS frt, fo.author_id AS fr_author
		FROM base b
		LEFT JOIN LATERAL (SELECT m.direction, m.sent_at FROM messages m
			WHERE m.ticket_id = b.id AND m.direction IN ('in','out') AND m.kind = '' ORDER BY m.sent_at, m.id LIMIT 1) fi ON true
		LEFT JOIN LATERAL (SELECT m.sent_at, m.author_id FROM messages m
			WHERE fi.direction = 'in' AND m.ticket_id = b.id AND m.direction = 'out' AND m.kind = '' AND m.sent_at >= fi.sent_at
			ORDER BY m.sent_at, m.id LIMIT 1) fo ON true
		WHERE b.created_at >= ` + q.F + ` AND b.created_at < ` + q.T + `),
	resolutions AS MATERIALIZED (
		SELECT DISTINCT ON (l.ticket_id) l.ticket_id, l.at, l.assignee_id, extract(epoch FROM l.at - b.created_at) / 60 AS mins
		FROM ticket_status_log l JOIN base b ON b.id = l.ticket_id
		WHERE l.at >= ` + q.F + ` AND l.at < ` + q.T + ` AND l.to_status IN ('resolved','closed')
			AND (l.from_status IS NULL OR l.from_status NOT IN ('resolved','closed'))
		ORDER BY l.ticket_id, l.at DESC),
	reopens AS (
		SELECT l.ticket_id, l.at FROM ticket_status_log l JOIN base b ON b.id = l.ticket_id
		WHERE l.at >= ` + q.F + ` AND l.at < ` + q.T + ` AND l.from_status IN ('resolved','closed') AND l.to_status IN ` + openSet + `),
	sent AS (
		SELECT m.ticket_id, m.direction, m.author_id, m.sent_at FROM messages m JOIN base b ON b.id = m.ticket_id
		WHERE m.direction IN ('out','note') AND m.kind = '' AND m.sent_at >= ` + q.F + ` AND m.sent_at < ` + q.T + `),
	buckets AS (
		SELECT gs AS b FROM generate_series(date_trunc(` + q.G + `, ` + q.F + ` AT TIME ZONE ` + q.TZ + `),
			date_trunc(` + q.G + `, (` + q.T + ` - interval '1 microsecond') AT TIME ZONE ` + q.TZ + `), ('1 ' || ` + q.G + `)::interval) gs)
	`
	q.args = *args
	return q
}

// bucket is the SQL for the local bucket start of a timestamp column.
func (q *rq) bucket(col string) string {
	return `date_trunc(` + q.G + `, ` + col + ` AT TIME ZONE ` + q.TZ + `)`
}

// TimeStat summarises durations in minutes.
type TimeStat struct {
	N      int      `json:"n"`
	Median *float64 `json:"median"`
	Avg    *float64 `json:"avg"`
	P90    *float64 `json:"p90"`
}

func statSQL(col, from string) string {
	return `(SELECT count(` + col + `) FROM ` + from + `), (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY ` + col + `) FROM ` + from + `),
		(SELECT avg(` + col + `) FROM ` + from + `), (SELECT percentile_cont(0.9) WITHIN GROUP (ORDER BY ` + col + `) FROM ` + from + `)`
}

// PeriodStats are the headline numbers of one period.
type PeriodStats struct {
	Created       int      `json:"created"`
	Resolved      int      `json:"resolved"`
	Reopened      int      `json:"reopened"`
	Replies       int      `json:"replies"`
	Notes         int      `json:"notes"`
	FirstResponse TimeStat `json:"first_response"`
	Resolution    TimeStat `json:"resolution"`
	// Customer tickets created in the period still waiting for a first reply.
	AwaitingReply int       `json:"awaiting_reply"`
	SLA           SLACounts `json:"sla"`
}

// SLACounts: tickets created in the period that had an SLA policy. The
// first-response target only counts tickets the customer started (a ticket
// an agent wrote first has nothing to respond to).
type SLACounts struct {
	WithPolicy   int `json:"with_policy"`
	RespMet      int `json:"resp_met"`
	RespBreached int `json:"resp_breached"`
	RespPending  int `json:"resp_pending"`
	ResMet       int `json:"res_met"`
	ResBreached  int `json:"res_breached"`
	ResPending   int `json:"res_pending"`
}

const slaCountsSQL = `count(*) FILTER (WHERE sla_policy_id IS NOT NULL),
	count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND from_customer IS TRUE AND first_responded_at IS NOT NULL AND NOT response_breached),
	count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND response_breached),
	count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND from_customer IS TRUE AND first_responded_at IS NULL AND NOT response_breached),
	count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND status IN ('resolved','closed') AND NOT resolution_breached),
	count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND resolution_breached),
	count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND status NOT IN ('resolved','closed') AND NOT resolution_breached)`

func scanSLA(c *SLACounts) []any {
	return []any{&c.WithPolicy, &c.RespMet, &c.RespBreached, &c.RespPending, &c.ResMet, &c.ResBreached, &c.ResPending}
}

func (s *Service) periodStats(ctx context.Context, f ReportFilter, from, to time.Time) (PeriodStats, error) {
	q := f.query(from, to)
	var p PeriodStats
	dest := []any{&p.Created, &p.AwaitingReply,
		&p.FirstResponse.N, &p.FirstResponse.Median, &p.FirstResponse.Avg, &p.FirstResponse.P90,
		&p.Resolved, &p.Resolution.Median, &p.Resolution.Avg, &p.Resolution.P90,
		&p.Reopened, &p.Replies, &p.Notes}
	dest = append(dest, scanSLA(&p.SLA)...)
	err := s.DB.QueryRow(ctx, q.head+`SELECT (SELECT count(*) FROM created),
		(SELECT count(*) FROM created WHERE from_customer AND frt IS NULL AND status NOT IN ('resolved','closed')),
		`+statSQL("frt", "created")+`,
		`+statSQL("mins", "resolutions")+`,
		(SELECT count(DISTINCT ticket_id) FROM reopens),
		(SELECT count(*) FROM sent WHERE direction = 'out'), (SELECT count(*) FROM sent WHERE direction = 'note'),
		sla.*
		FROM (SELECT `+slaCountsSQL+` FROM created) sla`, q.args...).Scan(dest...)
	p.Resolution.N = p.Resolved
	return p, err
}

// RangeInfo echoes the period the report covers.
type RangeInfo struct {
	From     string `json:"from"`
	To       string `json:"to"` // inclusive
	PrevFrom string `json:"prev_from"`
	PrevTo   string `json:"prev_to"`
	Grain    string `json:"grain"`
	TZ       string `json:"tz"`
}

func (f ReportFilter) info() RangeInfo {
	loc, _ := time.LoadLocation(f.TZ)
	pf, pt := f.previous()
	d := func(t time.Time) string { return t.In(loc).Format("2006-01-02") }
	return RangeInfo{From: d(f.From), To: d(f.To.AddDate(0, 0, -1)), PrevFrom: d(pf), PrevTo: d(pt.AddDate(0, 0, -1)), Grain: f.Grain, TZ: f.TZ}
}

// NowStats describe the queue right now (filters apply, the range does not).
type NowStats struct {
	Unresolved        int `json:"unresolved"`
	New               int `json:"new"`
	Open              int `json:"open"`
	Pending           int `json:"pending"`
	Snoozed           int `json:"snoozed"`
	Unassigned        int `json:"unassigned"`
	Overdue           int `json:"overdue"`
	ResponseOverdue   int `json:"response_overdue"`
	ResolutionOverdue int `json:"resolution_overdue"`
	UrgentHigh        int `json:"urgent_high"`
}

func (s *Service) nowStats(ctx context.Context, f ReportFilter) (NowStats, error) {
	q := f.query(f.From, f.To)
	var n NowStats
	err := s.DB.QueryRow(ctx, q.head+`SELECT count(*) FILTER (WHERE status IN `+openSet+`),
		count(*) FILTER (WHERE status = 'new'), count(*) FILTER (WHERE status = 'open'),
		count(*) FILTER (WHERE status = 'pending'), count(*) FILTER (WHERE status = 'snoozed'),
		count(*) FILTER (WHERE status IN ('new','open','pending') AND assignee_id IS NULL),
		count(*) FILTER (WHERE status IN ('new','open') AND (sla_due_at < now() OR resolution_due < now())),
		count(*) FILTER (WHERE status IN ('new','open') AND sla_due_at < now()),
		count(*) FILTER (WHERE status IN ('new','open') AND resolution_due < now()),
		count(*) FILTER (WHERE status IN `+openSet+` AND priority IN ('urgent','high'))
		FROM base`, q.args...).Scan(&n.Unresolved, &n.New, &n.Open, &n.Pending, &n.Snoozed, &n.Unassigned, &n.Overdue,
		&n.ResponseOverdue, &n.ResolutionOverdue, &n.UrgentHigh)
	return n, err
}

// SeriesPoint is one bucket of a time series; values by series key.
type SeriesPoint struct {
	Bucket string              `json:"bucket"`
	Values map[string]*float64 `json:"values"`
}

// series runs "SELECT bucket text, v1, v2…" and keys the values.
func (s *Service) series(ctx context.Context, q *rq, sql string, keys ...string) ([]SeriesPoint, error) {
	rows, err := s.DB.Query(ctx, q.head+sql, q.args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SeriesPoint{}
	for rows.Next() {
		var b string
		vals := make([]*float64, len(keys))
		dest := []any{&b}
		for i := range vals {
			dest = append(dest, &vals[i])
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		p := SeriesPoint{Bucket: b, Values: map[string]*float64{}}
		for i, k := range keys {
			p.Values[k] = vals[i]
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// volumeSeries: created and resolved per bucket.
func (s *Service) volumeSeries(ctx context.Context, q *rq) ([]SeriesPoint, error) {
	return s.series(ctx, q, `SELECT to_char(bk.b, 'YYYY-MM-DD'), coalesce(c.n, 0)::float8, coalesce(r.n, 0)::float8
		FROM buckets bk
		LEFT JOIN (SELECT `+q.bucket("created_at")+` AS b, count(*) AS n FROM created GROUP BY 1) c ON c.b = bk.b
		LEFT JOIN (SELECT `+q.bucket("at")+` AS b, count(*) AS n FROM resolutions GROUP BY 1) r ON r.b = bk.b
		ORDER BY bk.b`, "created", "resolved")
}

// Slice is one row of a breakdown.
type Slice struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Color string `json:"color,omitempty"`
	Count int    `json:"count"`
	// Open: how many of them are still unresolved.
	Open int `json:"open"`
}

func (s *Service) slices(ctx context.Context, q *rq, sql string) ([]Slice, error) {
	rows, err := s.DB.Query(ctx, q.head+sql, q.args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Slice, error) {
		var x Slice
		err := r.Scan(&x.Key, &x.Label, &x.Color, &x.Count, &x.Open)
		return x, err
	})
}

const openCount = `count(*) FILTER (WHERE c.status IN ` + openSet + `)`

// ---- Overview ----

type OverviewReport struct {
	Range    RangeInfo     `json:"range"`
	Current  PeriodStats   `json:"current"`
	Previous PeriodStats   `json:"previous"`
	Now      NowStats      `json:"now"`
	Series   []SeriesPoint `json:"series"`
}

func (s *Service) OverviewReport(ctx context.Context, f ReportFilter) (*OverviewReport, error) {
	if err := s.prepareReport(ctx, &f); err != nil {
		return nil, err
	}
	r := &OverviewReport{Range: f.info()}
	var err error
	if r.Current, err = s.periodStats(ctx, f, f.From, f.To); err != nil {
		return nil, err
	}
	pf, pt := f.previous()
	if r.Previous, err = s.periodStats(ctx, f, pf, pt); err != nil {
		return nil, err
	}
	if r.Now, err = s.nowStats(ctx, f); err != nil {
		return nil, err
	}
	r.Series, err = s.volumeSeries(ctx, f.query(f.From, f.To))
	return r, err
}

// ---- Volume ----

type FieldBreakdown struct {
	FieldID int64   `json:"field_id"`
	Label   string  `json:"label"`
	Type    bool    `json:"type"` // the built-in Type field
	Slices  []Slice `json:"slices"`
}

type VolumeReport struct {
	Range       RangeInfo        `json:"range"`
	Created     int              `json:"created"`
	PrevCreated int              `json:"prev_created"`
	Resolved    int              `json:"resolved"`
	Series      []SeriesPoint    `json:"series"`
	Heatmap     [7][24]int       `json:"heatmap"` // [Monday…Sunday][hour], local time
	Mailboxes   []Slice          `json:"mailboxes"`
	Priorities  []Slice          `json:"priorities"`
	Projects    []Slice          `json:"projects"`
	Groups      []Slice          `json:"groups"`
	Fields      []FieldBreakdown `json:"fields"`
	Tags        []Slice          `json:"tags"`
	Customers   []Slice          `json:"customers"` // key = email
}

func (s *Service) VolumeReport(ctx context.Context, f ReportFilter) (*VolumeReport, error) {
	if err := s.prepareReport(ctx, &f); err != nil {
		return nil, err
	}
	q := f.query(f.From, f.To)
	r := &VolumeReport{Range: f.info()}
	pf, pt := f.previous()
	pq := f.query(pf, pt)
	if err := s.DB.QueryRow(ctx, q.head+`SELECT (SELECT count(*) FROM created), (SELECT count(*) FROM resolutions)`, q.args...).Scan(&r.Created, &r.Resolved); err != nil {
		return nil, err
	}
	if err := s.DB.QueryRow(ctx, pq.head+`SELECT count(*) FROM created`, pq.args...).Scan(&r.PrevCreated); err != nil {
		return nil, err
	}
	var err error
	if r.Series, err = s.volumeSeries(ctx, q); err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, q.head+`SELECT extract(isodow FROM created_at AT TIME ZONE `+q.TZ+`)::int,
		extract(hour FROM created_at AT TIME ZONE `+q.TZ+`)::int, count(*) FROM created GROUP BY 1, 2`, q.args...)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var d, h, n int
		if err := rows.Scan(&d, &h, &n); err != nil {
			rows.Close()
			return nil, err
		}
		if d >= 1 && d <= 7 && h >= 0 && h < 24 {
			r.Heatmap[d-1][h] = n
		}
	}
	rows.Close()
	if r.Mailboxes, err = s.slices(ctx, q, `SELECT mb.id::text, coalesce(nullif(mb.display_name, ''), mb.email), mb.color, count(*), `+openCount+`
		FROM created c JOIN mailboxes mb ON mb.id = c.mailbox_id GROUP BY mb.id ORDER BY 4 DESC, 2`); err != nil {
		return nil, err
	}
	if r.Priorities, err = s.slices(ctx, q, `SELECT c.priority, c.priority, '', count(*), `+openCount+`
		FROM created c GROUP BY 1 ORDER BY CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`); err != nil {
		return nil, err
	}
	if r.Projects, err = s.slices(ctx, q, `SELECT coalesce(p.id, 0)::text, coalesce(p.name, ''), coalesce(p.color, ''), count(*), `+openCount+`
		FROM created c LEFT JOIN ticket_projects p ON p.id = c.project_id GROUP BY p.id ORDER BY 4 DESC, 2`); err != nil {
		return nil, err
	}
	if r.Groups, err = s.slices(ctx, q, `SELECT coalesce(g.id, 0)::text, coalesce(p.name || ' › ' || g.name, ''), coalesce(g.color, ''), count(*), `+openCount+`
		FROM created c LEFT JOIN ticket_groups g ON g.id = c.group_id LEFT JOIN ticket_projects p ON p.id = g.project_id
		GROUP BY g.id, p.name ORDER BY 4 DESC, 2`); err != nil {
		return nil, err
	}
	if r.Tags, err = s.slices(ctx, q, `SELECT tg.id::text, tg.name, tg.color, count(*), `+openCount+`
		FROM created c JOIN entity_tags et ON et.entity_type = 'ticket' AND et.entity_id = c.id JOIN tags tg ON tg.id = et.tag_id
		GROUP BY tg.id ORDER BY 4 DESC, 2 LIMIT 15`); err != nil {
		return nil, err
	}
	if r.Customers, err = s.slices(ctx, q, `SELECT lower(c.requester_email), coalesce(max(nullif(c.requester_name, '')), lower(c.requester_email)), '', count(*), `+openCount+`
		FROM created c WHERE c.requester_email <> '' GROUP BY 1 ORDER BY 4 DESC, 1 LIMIT 10`); err != nil {
		return nil, err
	}
	if r.Fields, err = s.fieldBreakdowns(ctx, q); err != nil {
		return nil, err
	}
	return r, nil
}

// fieldBreakdowns splits created tickets by every live dropdown field, the
// built-in Type first. Values are choice ids; labels come from the field.
func (s *Service) fieldBreakdowns(ctx context.Context, q *rq) ([]FieldBreakdown, error) {
	fields, err := s.Fields(ctx, false)
	if err != nil {
		return nil, err
	}
	out := []FieldBreakdown{}
	for _, fd := range fields {
		if fd.Kind != "dropdown" {
			continue
		}
		rows, err := s.DB.Query(ctx, q.head+`SELECT coalesce(c.fields->>'`+fmt.Sprint(fd.ID)+`', ''), count(*), `+openCount+`
			FROM created c GROUP BY 1 ORDER BY 2 DESC`, q.args...)
		if err != nil {
			return nil, err
		}
		labels := map[string]string{}
		for _, ch := range fd.Choices {
			labels[ch.ID] = ch.Label
		}
		b := FieldBreakdown{FieldID: fd.ID, Label: fd.Label, Type: fd.SystemKey == "type", Slices: []Slice{}}
		for rows.Next() {
			var x Slice
			if err := rows.Scan(&x.Key, &x.Count, &x.Open); err != nil {
				rows.Close()
				return nil, err
			}
			if x.Key == "" {
				x.Key = "none"
			} else if l, ok := labels[x.Key]; ok {
				x.Label = l
			} else {
				x.Label = "(removed choice)"
			}
			b.Slices = append(b.Slices, x)
		}
		rows.Close()
		out = append(out, b)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Type && !out[j].Type })
	return out, nil
}

// ---- Response and resolution times ----

type Dist struct {
	Key   string `json:"key"`
	Count int    `json:"count"`
}

type PriorityTimes struct {
	Priority      string   `json:"priority"`
	Created       int      `json:"created"`
	FirstResponse *float64 `json:"first_response"`
	Resolved      int      `json:"resolved"`
	Resolution    *float64 `json:"resolution"`
}

type TimesReport struct {
	Range      RangeInfo       `json:"range"`
	Current    PeriodStats     `json:"current"`
	Previous   PeriodStats     `json:"previous"`
	FirstDist  []Dist          `json:"first_dist"`
	ResDist    []Dist          `json:"res_dist"`
	Series     []SeriesPoint   `json:"series"` // first_response, resolution (medians, minutes)
	ByPriority []PriorityTimes `json:"by_priority"`
	OneTouch   int             `json:"one_touch"`   // resolved after exactly one reply
	NoReply    int             `json:"no_reply"`    // resolved without any reply
	RepliesAvg *float64        `json:"replies_avg"` // replies per resolved ticket that got one
}

var firstBuckets = []struct {
	key string
	max float64 // minutes, exclusive
}{{"lt1h", 60}, {"1to4h", 240}, {"4to8h", 480}, {"8to24h", 1440}, {"1to3d", 4320}, {"gt3d", -1}}

var resBuckets = []struct {
	key string
	max float64
}{{"lt4h", 240}, {"4to24h", 1440}, {"1to3d", 4320}, {"3to7d", 10080}, {"7to30d", 43200}, {"gt30d", -1}}

func caseSQL(col string, bs []struct {
	key string
	max float64
}) string {
	var b strings.Builder
	b.WriteString("CASE")
	for _, x := range bs {
		if x.max < 0 {
			b.WriteString(" ELSE '" + x.key + "' END")
		} else {
			fmt.Fprintf(&b, " WHEN %s < %g THEN '%s'", col, x.max, x.key)
		}
	}
	return b.String()
}

func (s *Service) dist(ctx context.Context, q *rq, col, from string, bs []struct {
	key string
	max float64
}) ([]Dist, error) {
	rows, err := s.DB.Query(ctx, q.head+`SELECT `+caseSQL(col, bs)+`, count(*) FROM `+from+` WHERE `+col+` IS NOT NULL GROUP BY 1`, q.args...)
	if err != nil {
		return nil, err
	}
	got := map[string]int{}
	for rows.Next() {
		var k string
		var n int
		if err := rows.Scan(&k, &n); err != nil {
			rows.Close()
			return nil, err
		}
		got[k] = n
	}
	rows.Close()
	out := make([]Dist, len(bs))
	for i, x := range bs {
		out[i] = Dist{Key: x.key, Count: got[x.key]}
	}
	return out, rows.Err()
}

func (s *Service) TimesReport(ctx context.Context, f ReportFilter) (*TimesReport, error) {
	if err := s.prepareReport(ctx, &f); err != nil {
		return nil, err
	}
	r := &TimesReport{Range: f.info()}
	var err error
	if r.Current, err = s.periodStats(ctx, f, f.From, f.To); err != nil {
		return nil, err
	}
	pf, pt := f.previous()
	if r.Previous, err = s.periodStats(ctx, f, pf, pt); err != nil {
		return nil, err
	}
	q := f.query(f.From, f.To)
	if r.FirstDist, err = s.dist(ctx, q, "frt", "created", firstBuckets); err != nil {
		return nil, err
	}
	if r.ResDist, err = s.dist(ctx, q, "mins", "resolutions", resBuckets); err != nil {
		return nil, err
	}
	if r.Series, err = s.series(ctx, q, `SELECT to_char(bk.b, 'YYYY-MM-DD'), c.m, r.m
		FROM buckets bk
		LEFT JOIN (SELECT `+q.bucket("created_at")+` AS b, percentile_cont(0.5) WITHIN GROUP (ORDER BY frt) AS m FROM created WHERE frt IS NOT NULL GROUP BY 1) c ON c.b = bk.b
		LEFT JOIN (SELECT `+q.bucket("at")+` AS b, percentile_cont(0.5) WITHIN GROUP (ORDER BY mins) AS m FROM resolutions GROUP BY 1) r ON r.b = bk.b
		ORDER BY bk.b`, "first_response", "resolution"); err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, q.head+`SELECT p.p,
		(SELECT count(*) FROM created c WHERE c.priority = p.p),
		(SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY frt) FROM created c WHERE c.priority = p.p),
		(SELECT count(*) FROM resolutions r JOIN base b ON b.id = r.ticket_id WHERE b.priority = p.p),
		(SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY r.mins) FROM resolutions r JOIN base b ON b.id = r.ticket_id WHERE b.priority = p.p)
		FROM unnest(ARRAY['urgent','high','normal','low']) WITH ORDINALITY AS p(p, n) ORDER BY p.n`, q.args...)
	if err != nil {
		return nil, err
	}
	r.ByPriority, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (PriorityTimes, error) {
		var x PriorityTimes
		err := row.Scan(&x.Priority, &x.Created, &x.FirstResponse, &x.Resolved, &x.Resolution)
		return x, err
	})
	if err != nil {
		return nil, err
	}
	err = s.DB.QueryRow(ctx, q.head+`SELECT count(*) FILTER (WHERE n = 1), count(*) FILTER (WHERE n = 0), avg(n) FILTER (WHERE n > 0)
		FROM (SELECT (SELECT count(*) FROM messages m WHERE m.ticket_id = r.ticket_id AND m.direction = 'out' AND m.kind = '' AND m.sent_at <= r.at) AS n
		      FROM resolutions r) x`, q.args...).Scan(&r.OneTouch, &r.NoReply, &r.RepliesAvg)
	return r, err
}

// ---- SLA ----

type SLARow struct {
	Key   string    `json:"key"`
	Label string    `json:"label"`
	SLA   SLACounts `json:"sla"`
}

type SLAReport struct {
	Range      RangeInfo     `json:"range"`
	Current    PeriodStats   `json:"current"`
	Previous   PeriodStats   `json:"previous"`
	Now        NowStats      `json:"now"`
	NoPolicy   int           `json:"no_policy"`
	Series     []SeriesPoint `json:"series"` // resp_met, resp_breached, res_met, res_breached
	ByPolicy   []SLARow      `json:"by_policy"`
	ByPriority []SLARow      `json:"by_priority"`
}

func (s *Service) slaRows(ctx context.Context, q *rq, sql string) ([]SLARow, error) {
	rows, err := s.DB.Query(ctx, q.head+sql, q.args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (SLARow, error) {
		var x SLARow
		err := row.Scan(append([]any{&x.Key, &x.Label}, scanSLA(&x.SLA)...)...)
		return x, err
	})
}

func (s *Service) SLAReport(ctx context.Context, f ReportFilter) (*SLAReport, error) {
	if err := s.prepareReport(ctx, &f); err != nil {
		return nil, err
	}
	r := &SLAReport{Range: f.info()}
	var err error
	if r.Current, err = s.periodStats(ctx, f, f.From, f.To); err != nil {
		return nil, err
	}
	pf, pt := f.previous()
	if r.Previous, err = s.periodStats(ctx, f, pf, pt); err != nil {
		return nil, err
	}
	if r.Now, err = s.nowStats(ctx, f); err != nil {
		return nil, err
	}
	q := f.query(f.From, f.To)
	if err = s.DB.QueryRow(ctx, q.head+`SELECT count(*) FROM created WHERE sla_policy_id IS NULL`, q.args...).Scan(&r.NoPolicy); err != nil {
		return nil, err
	}
	if r.Series, err = s.series(ctx, q, `SELECT to_char(bk.b, 'YYYY-MM-DD'), coalesce(c.rm, 0)::float8, coalesce(c.rb, 0)::float8, coalesce(c.sm, 0)::float8, coalesce(c.sb, 0)::float8
		FROM buckets bk LEFT JOIN (SELECT `+q.bucket("created_at")+` AS b,
			count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND from_customer IS TRUE AND first_responded_at IS NOT NULL AND NOT response_breached) AS rm,
			count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND response_breached) AS rb,
			count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND status IN ('resolved','closed') AND NOT resolution_breached) AS sm,
			count(*) FILTER (WHERE sla_policy_id IS NOT NULL AND resolution_breached) AS sb
			FROM created GROUP BY 1) c ON c.b = bk.b ORDER BY bk.b`, "resp_met", "resp_breached", "res_met", "res_breached"); err != nil {
		return nil, err
	}
	if r.ByPolicy, err = s.slaRows(ctx, q, `SELECT sp.id::text, sp.name, `+slaCountsSQL+`
		FROM created c JOIN sla_policies sp ON sp.id = c.sla_policy_id GROUP BY sp.id ORDER BY sp.position, sp.id`); err != nil {
		return nil, err
	}
	r.ByPriority, err = s.slaRows(ctx, q, `SELECT priority, priority, `+slaCountsSQL+`
		FROM created c GROUP BY priority ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`)
	return r, err
}

// ---- Agents, teams and groups ----

type AgentRow struct {
	ID           int64    `json:"id"` // 0 = unassigned / not attributed
	Name         string   `json:"name"`
	Active       bool     `json:"active"`
	Open         int      `json:"open"`    // new + open now
	Pending      int      `json:"pending"` // waiting on the customer
	Snoozed      int      `json:"snoozed"`
	Overdue      int      `json:"overdue"`
	Hot          int      `json:"hot"`      // unresolved urgent/high
	Assigned     int      `json:"assigned"` // created in the period, assigned to them now
	Resolved     int      `json:"resolved"`
	ResMedian    *float64 `json:"res_median"`
	ResBreached  int      `json:"res_breached"` // of their resolved tickets with a policy
	ResInSLA     int      `json:"res_in_sla"`
	Replies      int      `json:"replies"`
	Notes        int      `json:"notes"`
	FirstReplies int      `json:"first_replies"`
	FRMedian     *float64 `json:"fr_median"`
}

type GroupRow struct {
	ID         int64    `json:"id"` // team or group id; 0 = ungrouped
	Name       string   `json:"name"`
	Project    string   `json:"project,omitempty"`
	Color      string   `json:"color"`
	Unresolved int      `json:"unresolved"`
	Created    int      `json:"created"`
	Resolved   int      `json:"resolved"`
	FRMedian   *float64 `json:"fr_median"`
	ResMedian  *float64 `json:"res_median"`
	SLAMet     int      `json:"sla_met"`
	SLAMissed  int      `json:"sla_missed"`
}

type AgentsReport struct {
	Range  RangeInfo  `json:"range"`
	Agents []AgentRow `json:"agents"`
	Teams  []GroupRow `json:"teams"`
	Groups []GroupRow `json:"groups"`
}

func (s *Service) AgentsReport(ctx context.Context, f ReportFilter) (*AgentsReport, error) {
	if err := s.prepareReport(ctx, &f); err != nil {
		return nil, err
	}
	q := f.query(f.From, f.To)
	r := &AgentsReport{Range: f.info()}
	byID := map[int64]*AgentRow{}
	row := func(id int64) *AgentRow {
		if a, ok := byID[id]; ok {
			return a
		}
		a := &AgentRow{ID: id}
		byID[id] = a
		return a
	}
	// Everyone who works tickets, even with nothing to show yet.
	rows, err := s.DB.Query(ctx, `SELECT id FROM users WHERE status = 'active' AND role <> 'viewer' AND (role IN ('owner','admin') OR 'tickets' = ANY(modules))`)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		row(id)
	}
	type part struct {
		sql  string
		scan func(a *AgentRow) []any
	}
	parts := []part{
		{`SELECT coalesce(assignee_id, 0), count(*) FILTER (WHERE status IN ('new','open')), count(*) FILTER (WHERE status = 'pending'),
			count(*) FILTER (WHERE status = 'snoozed'),
			count(*) FILTER (WHERE status IN ('new','open') AND (sla_due_at < now() OR resolution_due < now())),
			count(*) FILTER (WHERE priority IN ('urgent','high'))
			FROM base WHERE status IN ` + openSet + ` GROUP BY 1`,
			func(a *AgentRow) []any { return []any{&a.Open, &a.Pending, &a.Snoozed, &a.Overdue, &a.Hot} }},
		{`SELECT coalesce(assignee_id, 0), count(*) FROM created GROUP BY 1`,
			func(a *AgentRow) []any { return []any{&a.Assigned} }},
		{`SELECT coalesce(r.assignee_id, 0), count(*), percentile_cont(0.5) WITHIN GROUP (ORDER BY r.mins),
			count(*) FILTER (WHERE b.resolution_breached), count(*) FILTER (WHERE b.sla_policy_id IS NOT NULL)
			FROM resolutions r JOIN base b ON b.id = r.ticket_id GROUP BY 1`,
			func(a *AgentRow) []any { return []any{&a.Resolved, &a.ResMedian, &a.ResBreached, &a.ResInSLA} }},
		{`SELECT coalesce(author_id, 0), count(*) FILTER (WHERE direction = 'out'), count(*) FILTER (WHERE direction = 'note' AND author_id IS NOT NULL)
			FROM sent GROUP BY 1`,
			func(a *AgentRow) []any { return []any{&a.Replies, &a.Notes} }},
		{`SELECT coalesce(fr_author, 0), count(*), percentile_cont(0.5) WITHIN GROUP (ORDER BY frt) FROM created WHERE frt IS NOT NULL GROUP BY 1`,
			func(a *AgentRow) []any { return []any{&a.FirstReplies, &a.FRMedian} }},
	}
	for _, p := range parts {
		rows, err := s.DB.Query(ctx, q.head+p.sql, q.args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id int64
			var tmp AgentRow
			if err := rows.Scan(append([]any{&id}, p.scan(&tmp)...)...); err != nil {
				rows.Close()
				return nil, err
			}
			a := row(id)
			dst, src := p.scan(a), p.scan(&tmp)
			for i := range dst {
				switch d := dst[i].(type) {
				case *int:
					*d = *src[i].(*int)
				case **float64:
					*d = *src[i].(**float64)
				}
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	all := make([]int64, 0, len(byID))
	for id := range byID {
		all = append(all, id)
	}
	names := map[int64]struct {
		name   string
		active bool
	}{}
	nrows, err := s.DB.Query(ctx, `SELECT id, coalesce(nullif(name, ''), email), status = 'active' FROM users WHERE id = ANY($1)`, all)
	if err != nil {
		return nil, err
	}
	for nrows.Next() {
		var id int64
		var n string
		var act bool
		if err := nrows.Scan(&id, &n, &act); err != nil {
			nrows.Close()
			return nil, err
		}
		names[id] = struct {
			name   string
			active bool
		}{n, act}
	}
	nrows.Close()
	r.Agents = []AgentRow{}
	for id, a := range byID {
		if id == 0 {
			a.Name = ""
		} else if n, ok := names[id]; ok {
			a.Name, a.Active = n.name, n.active
		} else {
			continue // user removed
		}
		r.Agents = append(r.Agents, *a)
	}
	sort.Slice(r.Agents, func(i, j int) bool {
		x, y := r.Agents[i], r.Agents[j]
		if (x.ID == 0) != (y.ID == 0) {
			return y.ID == 0
		}
		if x.Resolved != y.Resolved {
			return x.Resolved > y.Resolved
		}
		if x.Open != y.Open {
			return x.Open > y.Open
		}
		return strings.ToLower(x.Name) < strings.ToLower(y.Name)
	})
	if r.Teams, err = s.groupRows(ctx, q, `SELECT tm.id, tm.name, '', tm.color`, `FROM teams tm`, covers("tm.id"), "tm.name"); err != nil {
		return nil, err
	}
	r.Groups, err = s.groupRows(ctx, q, `SELECT coalesce(g.id, 0), coalesce(g.name, ''), coalesce(p.name, ''), coalesce(g.color, '')`,
		`FROM (SELECT DISTINCT group_id FROM base) k LEFT JOIN ticket_groups g ON g.id = k.group_id LEFT JOIN ticket_projects p ON p.id = g.project_id`,
		`t.group_id IS NOT DISTINCT FROM g.id`, "p.name NULLS LAST, g.name")
	return r, err
}

// groupRows computes the same figures for each team or group; match is a
// condition on ticket alias t.
func (s *Service) groupRows(ctx context.Context, q *rq, sel, from, match, order string) ([]GroupRow, error) {
	sql := q.head + sel + `,
		(SELECT count(*) FROM base t WHERE t.status IN ` + openSet + ` AND ` + match + `),
		(SELECT count(*) FROM created t WHERE ` + match + `),
		(SELECT count(*) FROM resolutions r JOIN base t ON t.id = r.ticket_id WHERE ` + match + `),
		(SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY t.frt) FROM created t WHERE ` + match + `),
		(SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY r.mins) FROM resolutions r JOIN base t ON t.id = r.ticket_id WHERE ` + match + `),
		(SELECT count(*) FROM created t WHERE ` + match + ` AND t.sla_policy_id IS NOT NULL AND NOT t.response_breached AND NOT t.resolution_breached
			AND t.first_responded_at IS NOT NULL AND t.status IN ('resolved','closed')),
		(SELECT count(*) FROM created t WHERE ` + match + ` AND (t.response_breached OR t.resolution_breached))
		` + from + ` ORDER BY ` + order
	rows, err := s.DB.Query(ctx, sql, q.args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (GroupRow, error) {
		var x GroupRow
		err := row.Scan(&x.ID, &x.Name, &x.Project, &x.Color, &x.Unresolved, &x.Created, &x.Resolved, &x.FRMedian, &x.ResMedian, &x.SLAMet, &x.SLAMissed)
		return x, err
	})
}

// ---- Backlog ----

type AgeCell struct {
	Age      string `json:"age"`
	Priority string `json:"priority"`
	Count    int    `json:"count"`
}

type BacklogTicket struct {
	ID         int64      `json:"id"`
	Subject    string     `json:"subject"`
	Requester  string     `json:"requester"`
	Status     string     `json:"status"`
	Priority   string     `json:"priority"`
	Assignee   string     `json:"assignee"`
	CreatedAt  time.Time  `json:"created_at"`
	Reopens    int        `json:"reopens,omitempty"`
	LastReopen *time.Time `json:"last_reopen,omitempty"`
}

type BacklogReport struct {
	Range        RangeInfo       `json:"range"`
	Now          NowStats        `json:"now"`
	Ages         []AgeCell       `json:"ages"`
	Groups       []Slice         `json:"groups"`
	Oldest       []BacklogTicket `json:"oldest"`
	Series       []SeriesPoint   `json:"series"` // unresolved at the end of each bucket
	Reopened     int             `json:"reopened"`
	Resolved     int             `json:"resolved"`
	MostReopened []BacklogTicket `json:"most_reopened"`
}

var ageBuckets = []struct {
	key string
	max float64
}{{"lt1d", 1440}, {"1to3d", 4320}, {"3to7d", 10080}, {"7to14d", 20160}, {"14to30d", 43200}, {"gt30d", -1}}

func (s *Service) BacklogReport(ctx context.Context, f ReportFilter) (*BacklogReport, error) {
	if err := s.prepareReport(ctx, &f); err != nil {
		return nil, err
	}
	q := f.query(f.From, f.To)
	r := &BacklogReport{Range: f.info()}
	var err error
	if r.Now, err = s.nowStats(ctx, f); err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, q.head+`SELECT `+caseSQL("extract(epoch FROM now() - created_at) / 60", ageBuckets)+`, priority, count(*)
		FROM base WHERE status IN `+openSet+` GROUP BY 1, 2`, q.args...)
	if err != nil {
		return nil, err
	}
	if r.Ages, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (AgeCell, error) {
		var x AgeCell
		err := row.Scan(&x.Age, &x.Priority, &x.Count)
		return x, err
	}); err != nil {
		return nil, err
	}
	if r.Groups, err = s.slices(ctx, q, `SELECT coalesce(g.id, 0)::text, coalesce(p.name || ' › ' || g.name, ''), coalesce(g.color, ''), count(*), count(*)
		FROM base c LEFT JOIN ticket_groups g ON g.id = c.group_id LEFT JOIN ticket_projects p ON p.id = g.project_id
		WHERE c.status IN `+openSet+` GROUP BY g.id, p.name ORDER BY 4 DESC, 2`); err != nil {
		return nil, err
	}
	if r.Oldest, err = s.backlogTickets(ctx, q, `SELECT b.id, b.subject, coalesce(nullif(b.requester_name, ''), b.requester_email), b.status, b.priority,
		coalesce(nullif(u.name, ''), u.email, ''), b.created_at, 0, NULL::timestamptz
		FROM base b LEFT JOIN users u ON u.id = b.assignee_id WHERE b.status IN `+openSet+` ORDER BY b.created_at, b.id LIMIT 10`); err != nil {
		return nil, err
	}
	if r.Series, err = s.series(ctx, q, `, iv AS (
			SELECT l.ticket_id, l.to_status, l.at, lead(l.at) OVER (PARTITION BY l.ticket_id ORDER BY l.at, l.id) AS until
			FROM ticket_status_log l JOIN base b ON b.id = l.ticket_id),
		ends AS (SELECT bk.b, least((bk.b + ('1 ' || `+q.G+`)::interval) AT TIME ZONE `+q.TZ+`, now()) AS e FROM buckets bk)
		SELECT to_char(ends.b, 'YYYY-MM-DD'), count(iv.ticket_id)::float8
		FROM ends LEFT JOIN iv ON iv.at < ends.e AND (iv.until IS NULL OR iv.until >= ends.e) AND iv.to_status IN `+openSet+`
		GROUP BY ends.b ORDER BY ends.b`, "unresolved"); err != nil {
		// The extra CTEs continue the WITH list in q.head.
		return nil, err
	}
	if err = s.DB.QueryRow(ctx, q.head+`SELECT (SELECT count(DISTINCT ticket_id) FROM reopens), (SELECT count(*) FROM resolutions)`, q.args...).Scan(&r.Reopened, &r.Resolved); err != nil {
		return nil, err
	}
	r.MostReopened, err = s.backlogTickets(ctx, q, `SELECT b.id, b.subject, coalesce(nullif(b.requester_name, ''), b.requester_email), b.status, b.priority,
		coalesce(nullif(u.name, ''), u.email, ''), b.created_at, count(*), max(ro.at)
		FROM reopens ro JOIN base b ON b.id = ro.ticket_id LEFT JOIN users u ON u.id = b.assignee_id
		GROUP BY b.id, b.subject, b.requester_name, b.requester_email, b.status, b.priority, u.name, u.email, b.created_at
		ORDER BY count(*) DESC, max(ro.at) DESC LIMIT 10`)
	return r, err
}

func (s *Service) backlogTickets(ctx context.Context, q *rq, sql string) ([]BacklogTicket, error) {
	rows, err := s.DB.Query(ctx, q.head+sql, q.args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (BacklogTicket, error) {
		var x BacklogTicket
		err := row.Scan(&x.ID, &x.Subject, &x.Requester, &x.Status, &x.Priority, &x.Assignee, &x.CreatedAt, &x.Reopens, &x.LastReopen)
		return x, err
	})
}
