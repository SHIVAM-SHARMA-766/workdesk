package helpdesk

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Priorities an SLA policy sets targets for, most urgent first.
var slaPriorities = []string{"urgent", "high", "normal", "low"}

// Target is one priority's row in a policy: minutes to the first response,
// to every later response after the customer writes again, and to
// resolution (0 = no target). Business=false counts clock time instead of
// the policy's business hours.
type Target struct {
	First    int  `json:"first"`
	Next     int  `json:"next"`
	Resolve  int  `json:"resolve"`
	Business bool `json:"business"`
}

// Escalation tells people when a due time has passed by After minutes.
type Escalation struct {
	After int     `json:"after"`
	Users []int64 `json:"users"`
}

// Escalations are steps for a missed response and a missed resolution.
type Escalations struct {
	Response   []Escalation `json:"response"`
	Resolution []Escalation `json:"resolution"`
}

// Policy is an SLA policy from Settings → SLA policies.
type Policy struct {
	ID             int64             `json:"id"`
	Name           string            `json:"name"`
	Description    string            `json:"description"`
	Position       int               `json:"position"`
	Active         bool              `json:"active"`
	IsDefault      bool              `json:"is_default"`
	CalendarID     int64             `json:"calendar_id"`
	ProjectIDs     []int64           `json:"project_ids"` // conditions; nil = any
	GroupIDs       []int64           `json:"group_ids"`
	TypeIDs        []string          `json:"type_ids"`
	Targets        map[string]Target `json:"targets"`
	PauseOnWaiting bool              `json:"pause_on_waiting"`
	RemindBefore   int               `json:"remind_before"`
	Escalations    Escalations       `json:"escalations"`
	OpenTickets    int               `json:"open_tickets"`
	UpdatedAt      time.Time         `json:"updated_at"`
}

func (p *Policy) target(priority string) Target {
	if t, ok := p.Targets[priority]; ok {
		return t
	}
	return p.Targets["normal"]
}

// matches reports whether a non-default policy covers a ticket.
func (p *Policy) matches(project, group *int64, typ string) bool {
	if p.ProjectIDs != nil && (project == nil || !slices.Contains(p.ProjectIDs, *project)) {
		return false
	}
	if p.GroupIDs != nil && (group == nil || !slices.Contains(p.GroupIDs, *group)) {
		return false
	}
	if p.TypeIDs != nil && !slices.Contains(p.TypeIDs, typ) {
		return false
	}
	return true
}

const policyCols = `p.id, p.name, p.description, p.position, p.active, p.is_default, p.calendar_id, p.project_ids, p.group_ids, p.type_ids,
	p.targets, p.pause_on_waiting, p.remind_before, p.escalations,
	(SELECT count(*) FROM tickets t WHERE t.sla_policy_id = p.id AND t.status IN ('new','open','pending','snoozed') AND t.deleted_at IS NULL)::int, p.updated_at`

type rowQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func scanPolicy(row pgx.Row) (Policy, error) {
	var p Policy
	var targets, esc []byte
	err := row.Scan(&p.ID, &p.Name, &p.Description, &p.Position, &p.Active, &p.IsDefault, &p.CalendarID, &p.ProjectIDs, &p.GroupIDs, &p.TypeIDs,
		&targets, &p.PauseOnWaiting, &p.RemindBefore, &esc, &p.OpenTickets, &p.UpdatedAt)
	if err == nil {
		_ = json.Unmarshal(targets, &p.Targets)
		_ = json.Unmarshal(esc, &p.Escalations)
		if p.Escalations.Response == nil {
			p.Escalations.Response = []Escalation{}
		}
		if p.Escalations.Resolution == nil {
			p.Escalations.Resolution = []Escalation{}
		}
	}
	return p, err
}

// Policies lists SLA policies in the order they are tried; the default last.
func (s *Service) Policies(ctx context.Context) ([]Policy, error) {
	return listPolicies(ctx, s.DB)
}

func listPolicies(ctx context.Context, q rowQuerier) ([]Policy, error) {
	rows, err := q.Query(ctx, `SELECT `+policyCols+` FROM sla_policies p ORDER BY p.is_default, p.position, p.id`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Policy, error) { return scanPolicy(r) })
	if out == nil {
		out = []Policy{}
	}
	return out, err
}

func (s *Service) policy(ctx context.Context, id int64) (Policy, error) {
	p, err := scanPolicy(s.DB.QueryRow(ctx, `SELECT `+policyCols+` FROM sla_policies p WHERE p.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return p, httpx.ErrNotFound
	}
	return p, err
}

// PolicyInput is the policy form; nil fields keep their value on update.
type PolicyInput struct {
	Name           *string            `json:"name"`
	Description    *string            `json:"description"`
	Active         *bool              `json:"active"`
	CalendarID     *int64             `json:"calendar_id"`
	ProjectIDs     *[]int64           `json:"project_ids"` // [] = any
	GroupIDs       *[]int64           `json:"group_ids"`
	TypeIDs        *[]string          `json:"type_ids"`
	Targets        *map[string]Target `json:"targets"`
	PauseOnWaiting *bool              `json:"pause_on_waiting"`
	RemindBefore   *int               `json:"remind_before"`
	Escalations    *Escalations       `json:"escalations"`
}

func slaErr(msg string) error { return httpx.NewError(http.StatusBadRequest, "invalid_sla", msg) }

const maxTargetMin = 525600 // one year

func checkTargets(t map[string]Target) (map[string]Target, error) {
	out := map[string]Target{}
	for _, pr := range slaPriorities {
		v, ok := t[pr]
		if !ok {
			return nil, slaErr("Set targets for every priority (urgent, high, normal, low).")
		}
		for _, m := range []int{v.First, v.Next, v.Resolve} {
			if m < 0 || m > maxTargetMin {
				return nil, slaErr("Targets must be between 0 (none) and one year.")
			}
		}
		out[pr] = v
	}
	if len(t) != len(slaPriorities) {
		return nil, slaErr("Unknown priority in the targets.")
	}
	return out, nil
}

func (s *Service) checkPolicyRefs(ctx context.Context, in *PolicyInput) error {
	count := func(table string, ids []int64) error {
		if len(ids) == 0 {
			return nil
		}
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM `+table+` WHERE id = ANY($1)`, ids).Scan(&n); err != nil {
			return err
		}
		if n != len(ids) {
			return slaErr("Some of the picked " + map[string]string{"ticket_projects": "clients", "ticket_groups": "groups", "users": "people", "business_calendars": "business hours"}[table] + " no longer exist.")
		}
		return nil
	}
	if in.CalendarID != nil {
		if err := count("business_calendars", []int64{*in.CalendarID}); err != nil {
			return err
		}
	}
	if in.ProjectIDs != nil {
		if err := count("ticket_projects", *in.ProjectIDs); err != nil {
			return err
		}
	}
	if in.GroupIDs != nil {
		if err := count("ticket_groups", *in.GroupIDs); err != nil {
			return err
		}
	}
	if in.TypeIDs != nil && len(*in.TypeIDs) > 0 {
		var raw []byte
		if err := s.DB.QueryRow(ctx, `SELECT choices FROM ticket_fields WHERE system_key='type'`).Scan(&raw); err != nil {
			return err
		}
		var choices []Choice
		_ = json.Unmarshal(raw, &choices)
		for _, t := range *in.TypeIDs {
			if !slices.ContainsFunc(choices, func(c Choice) bool { return c.ID == t }) {
				return slaErr("A picked ticket type no longer exists.")
			}
		}
	}
	if in.Escalations != nil {
		var people []int64
		for _, steps := range [][]Escalation{in.Escalations.Response, in.Escalations.Resolution} {
			if len(steps) > 4 {
				return slaErr("At most four escalation levels each.")
			}
			for i, e := range steps {
				if e.After < 0 || e.After > maxTargetMin {
					return slaErr("Escalation delays must be between 0 and one year.")
				}
				if len(e.Users) == 0 {
					return slaErr("Each escalation level needs at least one person.")
				}
				if i > 0 && e.After <= steps[i-1].After {
					return slaErr("Each escalation level must come after the previous one.")
				}
				for _, u := range e.Users {
					if !slices.Contains(people, u) {
						people = append(people, u)
					}
				}
			}
		}
		if err := count("users", people); err != nil {
			return err
		}
	}
	if in.RemindBefore != nil && (*in.RemindBefore < 0 || *in.RemindBefore > 10080) {
		return slaErr("Reminders can be at most a week before the due time.")
	}
	return nil
}

func nilIfEmpty[T any](v *[]T) []T {
	if v == nil || len(*v) == 0 {
		return nil
	}
	return *v
}

func policyNameTaken(err error) error {
	if err != nil && strings.Contains(err.Error(), "sla_policies_name_key") {
		return httpx.NewError(http.StatusConflict, "name_taken", "Another SLA policy already has this name.")
	}
	return err
}

// CreatePolicy adds a policy just above the default.
func (s *Service) CreatePolicy(ctx context.Context, in PolicyInput) (Policy, error) {
	if in.Name == nil || strings.TrimSpace(*in.Name) == "" || len([]rune(strings.TrimSpace(*in.Name))) > 80 {
		return Policy{}, slaErr("Name must be 1–80 characters.")
	}
	if in.Targets == nil {
		return Policy{}, slaErr("Set targets for every priority.")
	}
	targets, err := checkTargets(*in.Targets)
	if err != nil {
		return Policy{}, err
	}
	if nilIfEmpty(in.ProjectIDs) == nil && nilIfEmpty(in.GroupIDs) == nil && nilIfEmpty(in.TypeIDs) == nil {
		return Policy{}, slaErr("Pick at least one condition (clients, groups or types). The default policy covers everything else.")
	}
	if err := s.checkPolicyRefs(ctx, &in); err != nil {
		return Policy{}, err
	}
	cal := int64(0)
	if in.CalendarID != nil {
		cal = *in.CalendarID
	}
	desc := ""
	if in.Description != nil {
		desc = strings.TrimSpace(*in.Description)
	}
	esc := Escalations{Response: []Escalation{}, Resolution: []Escalation{}}
	if in.Escalations != nil {
		esc = *in.Escalations
	}
	tj, _ := json.Marshal(targets)
	ej, _ := json.Marshal(esc)
	remind, pause, active := 0, true, true
	if in.RemindBefore != nil {
		remind = *in.RemindBefore
	}
	if in.PauseOnWaiting != nil {
		pause = *in.PauseOnWaiting
	}
	if in.Active != nil {
		active = *in.Active
	}
	var id int64
	err = s.DB.QueryRow(ctx, `INSERT INTO sla_policies (name, description, position, active, calendar_id, project_ids, group_ids, type_ids,
		targets, pause_on_waiting, remind_before, escalations)
		VALUES ($1, $2, coalesce((SELECT max(position) + 1 FROM sla_policies WHERE NOT is_default), 0), $3,
		        coalesce(nullif($4::bigint, 0), (SELECT id FROM business_calendars WHERE is_default)), $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
		strings.TrimSpace(*in.Name), desc, active, cal, nilIfEmpty(in.ProjectIDs), nilIfEmpty(in.GroupIDs), nilIfEmpty(in.TypeIDs),
		tj, pause, remind, ej).Scan(&id)
	if err != nil {
		return Policy{}, policyNameTaken(err)
	}
	_ = activity.Record(ctx, s.DB, "sla_policy", id, "created", map[string]any{"name": strings.TrimSpace(*in.Name)})
	if err := s.RecomputeOpenSLA(ctx); err != nil {
		return Policy{}, err
	}
	return s.policy(ctx, id)
}

// UpdatePolicy changes a policy and re-times every open ticket. The default
// policy keeps no conditions and cannot be turned off.
func (s *Service) UpdatePolicy(ctx context.Context, id int64, in PolicyInput) (Policy, error) {
	cur, err := s.policy(ctx, id)
	if err != nil {
		return Policy{}, err
	}
	if cur.IsDefault && (in.Active != nil && !*in.Active || nilIfEmpty(in.ProjectIDs) != nil || nilIfEmpty(in.GroupIDs) != nil || nilIfEmpty(in.TypeIDs) != nil) {
		return Policy{}, slaErr("The default policy covers every ticket and is always on.")
	}
	if err := s.checkPolicyRefs(ctx, &in); err != nil {
		return Policy{}, err
	}
	name, desc := cur.Name, cur.Description
	if in.Name != nil {
		name = strings.TrimSpace(*in.Name)
		if name == "" || len([]rune(name)) > 80 {
			return Policy{}, slaErr("Name must be 1–80 characters.")
		}
	}
	if in.Description != nil {
		desc = strings.TrimSpace(*in.Description)
	}
	targets := cur.Targets
	if in.Targets != nil {
		if targets, err = checkTargets(*in.Targets); err != nil {
			return Policy{}, err
		}
	}
	projects, groups, types := cur.ProjectIDs, cur.GroupIDs, cur.TypeIDs
	if in.ProjectIDs != nil {
		projects = nilIfEmpty(in.ProjectIDs)
	}
	if in.GroupIDs != nil {
		groups = nilIfEmpty(in.GroupIDs)
	}
	if in.TypeIDs != nil {
		types = nilIfEmpty(in.TypeIDs)
	}
	if !cur.IsDefault && projects == nil && groups == nil && types == nil {
		return Policy{}, slaErr("Pick at least one condition (clients, groups or types).")
	}
	active, pause, remind, cal, esc := cur.Active, cur.PauseOnWaiting, cur.RemindBefore, cur.CalendarID, cur.Escalations
	if in.Active != nil {
		active = *in.Active
	}
	if in.PauseOnWaiting != nil {
		pause = *in.PauseOnWaiting
	}
	if in.RemindBefore != nil {
		remind = *in.RemindBefore
	}
	if in.CalendarID != nil {
		cal = *in.CalendarID
	}
	if in.Escalations != nil {
		esc = *in.Escalations
	}
	tj, _ := json.Marshal(targets)
	ej, _ := json.Marshal(esc)
	if _, err := s.DB.Exec(ctx, `UPDATE sla_policies SET name=$2, description=$3, active=$4, calendar_id=$5, project_ids=$6, group_ids=$7,
		type_ids=$8, targets=$9, pause_on_waiting=$10, remind_before=$11, escalations=$12, updated_at=now() WHERE id=$1`,
		id, name, desc, active, cal, projects, groups, types, tj, pause, remind, ej); err != nil {
		return Policy{}, policyNameTaken(err)
	}
	_ = activity.Record(ctx, s.DB, "sla_policy", id, "updated", map[string]any{"name": name})
	if err := s.RecomputeOpenSLA(ctx); err != nil {
		return Policy{}, err
	}
	return s.policy(ctx, id)
}

// MovePolicy swaps a policy with its neighbour in the matching order.
func (s *Service) MovePolicy(ctx context.Context, id int64, dir int) error {
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM sla_policies WHERE NOT is_default ORDER BY position, id FOR UPDATE`)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
		if err != nil {
			return err
		}
		i := slices.Index(ids, id)
		if i < 0 {
			return httpx.NewError(http.StatusConflict, "default_policy", "The default policy always comes last.")
		}
		j := i + dir
		if j < 0 || j >= len(ids) {
			return nil
		}
		ids[i], ids[j] = ids[j], ids[i]
		for pos, pid := range ids {
			if _, err := tx.Exec(ctx, `UPDATE sla_policies SET position=$2 WHERE id=$1`, pid, pos); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	return s.RecomputeOpenSLA(ctx)
}

// DeletePolicy removes a non-default policy; its tickets move to whichever
// policy matches them next.
func (s *Service) DeletePolicy(ctx context.Context, id int64) error {
	p, err := s.policy(ctx, id)
	if err != nil {
		return err
	}
	if p.IsDefault {
		return httpx.NewError(http.StatusConflict, "default_policy", "The default policy cannot be deleted.")
	}
	if _, err := s.DB.Exec(ctx, `DELETE FROM sla_policies WHERE id=$1`, id); err != nil {
		return err
	}
	_ = activity.Record(ctx, s.DB, "sla_policy", id, "deleted", map[string]any{"name": p.Name})
	return s.RecomputeOpenSLA(ctx)
}

// --- business-hours calendars ---

const calendarCols = `c.id, c.name, c.time_zone, c.all_day, c.week, c.holidays, c.is_default,
	(SELECT count(*) FROM sla_policies p WHERE p.calendar_id = c.id)::int`

func scanCalendar(row pgx.Row) (Calendar, error) {
	var c Calendar
	var week, hol []byte
	err := row.Scan(&c.ID, &c.Name, &c.TimeZone, &c.AllDay, &week, &hol, &c.IsDefault, &c.Policies)
	if err == nil {
		var w []DaySpan
		_ = json.Unmarshal(week, &w)
		for i := 0; i < 7 && i < len(w); i++ {
			c.Week[i] = w[i]
		}
		_ = json.Unmarshal(hol, &c.Holidays)
		if c.Holidays == nil {
			c.Holidays = []Holiday{}
		}
	}
	return c, err
}

func (s *Service) Calendars(ctx context.Context) ([]Calendar, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+calendarCols+` FROM business_calendars c ORDER BY NOT c.is_default, lower(c.name)`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Calendar, error) { return scanCalendar(r) })
	if out == nil {
		out = []Calendar{}
	}
	return out, err
}

func loadCalendar(ctx context.Context, q rowQuerier, id int64) (Calendar, error) {
	c, err := scanCalendar(q.QueryRow(ctx, `SELECT `+calendarCols+` FROM business_calendars c WHERE c.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return c, httpx.ErrNotFound
	}
	return c, err
}

func calendarNameTaken(err error) error {
	if err != nil && strings.Contains(err.Error(), "business_calendars_name_key") {
		return httpx.NewError(http.StatusConflict, "name_taken", "Another calendar already has this name.")
	}
	return err
}

func (c *Calendar) clean() {
	c.Name = strings.TrimSpace(c.Name)
	for i := range c.Holidays {
		c.Holidays[i].Name = strings.TrimSpace(c.Holidays[i].Name)
	}
	slices.SortFunc(c.Holidays, func(a, b Holiday) int { return strings.Compare(a.Date, b.Date) })
	if c.Holidays == nil {
		c.Holidays = []Holiday{}
	}
}

// SaveCalendar creates (id 0) or updates a business-hours calendar, then
// re-times open tickets.
func (s *Service) SaveCalendar(ctx context.Context, id int64, c Calendar) (Calendar, error) {
	c.clean()
	if err := c.validate(); err != nil {
		return Calendar{}, err
	}
	week, _ := json.Marshal(c.Week)
	hol, _ := json.Marshal(c.Holidays)
	if id == 0 {
		if err := s.DB.QueryRow(ctx, `INSERT INTO business_calendars (name, time_zone, all_day, week, holidays) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
			c.Name, c.TimeZone, c.AllDay, week, hol).Scan(&id); err != nil {
			return Calendar{}, calendarNameTaken(err)
		}
		_ = activity.Record(ctx, s.DB, "business_calendar", id, "created", map[string]any{"name": c.Name})
	} else {
		tag, err := s.DB.Exec(ctx, `UPDATE business_calendars SET name=$2, time_zone=$3, all_day=$4, week=$5, holidays=$6, updated_at=now() WHERE id=$1`,
			id, c.Name, c.TimeZone, c.AllDay, week, hol)
		if err != nil {
			return Calendar{}, calendarNameTaken(err)
		}
		if tag.RowsAffected() == 0 {
			return Calendar{}, httpx.ErrNotFound
		}
		_ = activity.Record(ctx, s.DB, "business_calendar", id, "updated", map[string]any{"name": c.Name})
		if err := s.RecomputeOpenSLA(ctx); err != nil {
			return Calendar{}, err
		}
	}
	return loadCalendar(ctx, s.DB, id)
}

// DeleteCalendar removes a calendar no policy uses (never the default).
func (s *Service) DeleteCalendar(ctx context.Context, id int64) error {
	c, err := loadCalendar(ctx, s.DB, id)
	if err != nil {
		return err
	}
	if c.IsDefault {
		return httpx.NewError(http.StatusConflict, "default_calendar", "The default calendar cannot be deleted.")
	}
	if c.Policies > 0 {
		return httpx.NewError(http.StatusConflict, "calendar_in_use", "SLA policies use these hours. Move them to other hours first.")
	}
	if _, err := s.DB.Exec(ctx, `DELETE FROM business_calendars WHERE id=$1`, id); err != nil {
		return err
	}
	_ = activity.Record(ctx, s.DB, "business_calendar", id, "deleted", map[string]any{"name": c.Name})
	return nil
}
