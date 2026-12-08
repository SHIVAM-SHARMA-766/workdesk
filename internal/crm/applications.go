package crm

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

var statuses = []string{"wishlist", "applied", "screening", "interviewing", "offer", "accepted", "rejected", "withdrawn"}

func validStatus(s string) bool {
	for _, v := range statuses {
		if v == s {
			return true
		}
	}
	return false
}

func closedStatus(s string) bool { return s == "accepted" || s == "rejected" || s == "withdrawn" }

// AppCard is an application as shown on the pipeline board.
type AppCard struct {
	ID            int64      `json:"id"`
	CompanyID     int64      `json:"company_id"`
	CompanyName   string     `json:"company_name"`
	Role          string     `json:"role"`
	Status        string     `json:"status"`
	Position      float64    `json:"position"`
	Location      string     `json:"location"`
	Source        string     `json:"source"`
	RecruiterName string     `json:"recruiter_name"`
	AppliedAt     *string    `json:"applied_at"`
	FollowUpAt    *time.Time `json:"follow_up_at"`
	NextRoundAt   *time.Time `json:"next_round_at"`
	NextRoundName string     `json:"next_round_name"`
	Rounds        int        `json:"rounds"`
	HasOffer      bool       `json:"has_offer"`
	UpdatedAt     time.Time  `json:"updated_at"`
}

const cardSelect = `SELECT a.id, a.company_id, c.name, a.role, a.status, a.position, a.location, a.source, coalesce(r.name, ''),
	to_char(a.applied_at, 'YYYY-MM-DD'), a.follow_up_at,
	(SELECT min(scheduled_at) FROM interview_rounds x WHERE x.application_id = a.id AND x.outcome = 'pending' AND x.scheduled_at >= now() - interval '2 hours'),
	coalesce((SELECT name FROM interview_rounds x WHERE x.application_id = a.id AND x.outcome = 'pending' AND x.scheduled_at >= now() - interval '2 hours' ORDER BY scheduled_at LIMIT 1), ''),
	(SELECT count(*) FROM interview_rounds x WHERE x.application_id = a.id),
	EXISTS (SELECT 1 FROM offers o WHERE o.application_id = a.id), a.updated_at
	FROM applications a JOIN companies c ON c.id = a.company_id LEFT JOIN contacts r ON r.id = a.recruiter_contact_id`

func (s *Service) appCards(ctx context.Context, where string, args ...any) ([]AppCard, error) {
	rows, err := s.DB.Query(ctx, cardSelect+` WHERE `+where+` ORDER BY a.position, a.id`, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[AppCard])
	if out == nil {
		out = []AppCard{}
	}
	return out, err
}

// Pipeline returns all applications; closed ones only from the last N days unless all=true.
func (s *Service) Pipeline(ctx context.Context, q string, all bool) ([]AppCard, error) {
	q = strings.TrimSpace(q)
	return s.appCards(ctx, `($1 = '' OR a.role ILIKE '%' || $1 || '%' OR c.name ILIKE '%' || $1 || '%')
		AND ($2 OR a.closed_at IS NULL OR a.closed_at > now() - interval '60 days')`, q, all)
}

type AppInput struct {
	CompanyID          *int64     `json:"company_id"`
	CompanyName        *string    `json:"company_name"`
	Role               *string    `json:"role"`
	Status             *string    `json:"status"`
	Source             *string    `json:"source"`
	URL                *string    `json:"url"`
	JDText             *string    `json:"jd_text"`
	Location           *string    `json:"location"`
	SalaryRange        *string    `json:"salary_range"`
	RecruiterContactID *int64     `json:"recruiter_contact_id"` // 0 clears
	AppliedAt          *string    `json:"applied_at"`           // YYYY-MM-DD, "" clears
	FollowUpAt         *time.Time `json:"follow_up_at"`
	ClearFollowUp      bool       `json:"clear_follow_up"`
	Notes              *string    `json:"notes"`
}

func (in *AppInput) validate() error {
	limits := map[string]int{"role": 160, "source": 120, "url": 1000, "jd_text": 200000, "location": 120, "salary_range": 120, "notes": 50000}
	for k, p := range map[string]*string{"role": in.Role, "source": in.Source, "url": in.URL, "jd_text": in.JDText, "location": in.Location, "salary_range": in.SalaryRange, "notes": in.Notes} {
		if p != nil {
			v, err := clean(*p, limits[k], k)
			if err != nil {
				return err
			}
			*p = v
		}
	}
	if in.Role != nil && *in.Role == "" {
		return invalid("role is required")
	}
	if in.Status != nil && !validStatus(*in.Status) {
		return invalid("unknown status %q", *in.Status)
	}
	if in.URL != nil && *in.URL != "" && !strings.HasPrefix(*in.URL, "http://") && !strings.HasPrefix(*in.URL, "https://") {
		return invalid("URL must start with http:// or https://")
	}
	if in.AppliedAt != nil && *in.AppliedAt != "" {
		if _, err := time.Parse("2006-01-02", *in.AppliedAt); err != nil {
			return invalid("applied date must be YYYY-MM-DD")
		}
	}
	return nil
}

func (s *Service) CreateApp(ctx context.Context, in AppInput) (AppCard, error) {
	if in.Role == nil {
		return AppCard{}, invalid("role is required")
	}
	if err := in.validate(); err != nil {
		return AppCard{}, err
	}
	status := "wishlist"
	if in.Status != nil {
		status = *in.Status
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		cname := ""
		if in.CompanyName != nil {
			cname = *in.CompanyName
		}
		company, err := s.companyFor(ctx, tx, in.CompanyID, cname)
		if err != nil {
			return err
		}
		if company == nil {
			return invalid("company is required")
		}
		var applied *string
		if in.AppliedAt != nil && *in.AppliedAt != "" {
			applied = in.AppliedAt
		} else if status != "wishlist" {
			d := s.now().Format("2006-01-02")
			applied = &d
		}
		var recruiter *int64
		if in.RecruiterContactID != nil && *in.RecruiterContactID != 0 {
			recruiter = in.RecruiterContactID
		}
		str := func(p *string) string {
			if p == nil {
				return ""
			}
			return *p
		}
		if err := tx.QueryRow(ctx, `INSERT INTO applications (company_id, role, status, position, source, url, jd_text, location, salary_range,
			recruiter_contact_id, applied_at, follow_up_at, notes, closed_at)
			VALUES ($1,$2,$3, coalesce((SELECT min(position) FROM applications WHERE status=$3), 1024) - 1024, $4,$5,$6,$7,$8,$9,$10::date,$11,$12,
			        CASE WHEN $3 IN ('accepted','rejected','withdrawn') THEN now() END) RETURNING id`,
			*company, *in.Role, status, str(in.Source), str(in.URL), str(in.JDText), str(in.Location), str(in.SalaryRange),
			recruiter, applied, in.FollowUpAt, str(in.Notes)).Scan(&id); err != nil {
			if strings.Contains(err.Error(), "recruiter_contact_id") {
				return invalid("recruiter contact not found")
			}
			return err
		}
		return activity.Record(ctx, tx, "application", id, "created", map[string]any{"status": status})
	})
	if err != nil {
		return AppCard{}, err
	}
	return s.card(ctx, id)
}

func (s *Service) card(ctx context.Context, id int64) (AppCard, error) {
	cards, err := s.appCards(ctx, `a.id = $1`, id)
	if err != nil {
		return AppCard{}, err
	}
	if len(cards) == 0 {
		return AppCard{}, pgx.ErrNoRows
	}
	return cards[0], nil
}

func (s *Service) UpdateApp(ctx context.Context, id int64, in AppInput) (AppCard, error) {
	if err := in.validate(); err != nil {
		return AppCard{}, err
	}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var cur string
		if err := tx.QueryRow(ctx, `SELECT status FROM applications WHERE id=$1 FOR UPDATE`, id).Scan(&cur); err != nil {
			return err
		}
		var company *int64
		if in.CompanyID != nil || in.CompanyName != nil {
			cname := ""
			if in.CompanyName != nil {
				cname = *in.CompanyName
			}
			var err error
			if company, err = s.companyFor(ctx, tx, in.CompanyID, cname); err != nil {
				return err
			}
		}
		if in.Status != nil && *in.Status != cur {
			if err := s.setStatus(ctx, tx, id, *in.Status); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE applications SET company_id=coalesce($2, company_id), role=coalesce($3, role), source=coalesce($4, source),
			url=coalesce($5, url), jd_text=coalesce($6, jd_text), location=coalesce($7, location), salary_range=coalesce($8, salary_range),
			recruiter_contact_id = CASE WHEN $9::bigint IS NULL THEN recruiter_contact_id WHEN $9::bigint = 0 THEN NULL ELSE $9::bigint END,
			applied_at = CASE WHEN $10::text IS NULL THEN applied_at WHEN $10::text = '' THEN NULL ELSE $10::date END,
			follow_up_at = CASE WHEN $12 THEN NULL ELSE coalesce($11, follow_up_at) END,
			notes=coalesce($13, notes), updated_at=now() WHERE id=$1`,
			id, company, in.Role, in.Source, in.URL, in.JDText, in.Location, in.SalaryRange, in.RecruiterContactID, in.AppliedAt,
			in.FollowUpAt, in.ClearFollowUp, in.Notes)
		if err != nil && strings.Contains(err.Error(), "recruiter_contact_id") {
			return invalid("recruiter contact not found")
		}
		return err
	})
	if err != nil {
		return AppCard{}, err
	}
	return s.card(ctx, id)
}

// setStatus moves an application to the top of another column and keeps
// applied_at / closed_at consistent.
func (s *Service) setStatus(ctx context.Context, tx pgx.Tx, id int64, status string) error {
	if !validStatus(status) {
		return invalid("unknown status %q", status)
	}
	_, err := tx.Exec(ctx, `UPDATE applications SET status=$2,
		applied_at = CASE WHEN applied_at IS NULL AND $2 <> 'wishlist' THEN $3::date ELSE applied_at END,
		closed_at = CASE WHEN $2 IN ('accepted','rejected','withdrawn') THEN coalesce(closed_at, now()) ELSE NULL END,
		updated_at = now() WHERE id=$1`, id, status, s.now().Format("2006-01-02"))
	if err != nil {
		return err
	}
	return activity.Record(ctx, tx, "application", id, "status", map[string]any{"to": status})
}

type MoveInput struct {
	Status   string `json:"status"`
	AfterID  int64  `json:"after_id"`
	BeforeID int64  `json:"before_id"`
}

// Move places a card in a pipeline column between two neighbours (fractional positions).
func (s *Service) Move(ctx context.Context, id int64, in MoveInput) (AppCard, error) {
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var cur string
		if err := tx.QueryRow(ctx, `SELECT status FROM applications WHERE id=$1 FOR UPDATE`, id).Scan(&cur); err != nil {
			return err
		}
		if in.Status != cur {
			if err := s.setStatus(ctx, tx, id, in.Status); err != nil {
				return err
			}
		}
		pos := func(nid int64) (*float64, error) {
			if nid == 0 || nid == id {
				return nil, nil
			}
			var p float64
			if err := tx.QueryRow(ctx, `SELECT position FROM applications WHERE id=$1 AND status=$2`, nid, in.Status).Scan(&p); err != nil {
				return nil, invalid("neighbour card is not in that column")
			}
			return &p, nil
		}
		a, err := pos(in.AfterID)
		if err != nil {
			return err
		}
		b, err := pos(in.BeforeID)
		if err != nil {
			return err
		}
		var p float64
		switch {
		case a != nil && b != nil:
			p = (*a + *b) / 2
		case a != nil:
			p = *a + 1024
		case b != nil:
			p = *b - 1024
		default:
			if err := tx.QueryRow(ctx, `SELECT coalesce(max(position), 0) + 1024 FROM applications WHERE status=$1 AND id <> $2`, in.Status, id).Scan(&p); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `UPDATE applications SET position=$2 WHERE id=$1`, id, p)
		return err
	})
	if err != nil {
		return AppCard{}, err
	}
	return s.card(ctx, id)
}

func (s *Service) DeleteApp(ctx context.Context, id int64) error {
	tag, err := s.DB.Exec(ctx, `DELETE FROM applications WHERE id=$1`, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	if err == nil {
		_, _ = s.DB.Exec(ctx, `DELETE FROM links WHERE (src_type='application' AND src_id=$1) OR (dst_type='application' AND dst_id=$1)`, id)
	}
	return err
}

// --- rounds ---

type Round struct {
	ID            int64      `json:"id"`
	ApplicationID int64      `json:"application_id"`
	Name          string     `json:"name"`
	Kind          string     `json:"kind"`
	ScheduledAt   *time.Time `json:"scheduled_at"`
	DurationMin   int        `json:"duration_min"`
	Location      string     `json:"location"`
	Interviewers  string     `json:"interviewers"`
	Outcome       string     `json:"outcome"`
	Feedback      string     `json:"feedback"`
}

var roundKinds = map[string]bool{"phone": true, "technical": true, "system_design": true, "coding": true, "hr": true, "managerial": true, "assignment": true, "other": true}
var outcomes = map[string]bool{"pending": true, "passed": true, "failed": true, "cancelled": true}

type RoundInput struct {
	Name          *string    `json:"name"`
	Kind          *string    `json:"kind"`
	ScheduledAt   *time.Time `json:"scheduled_at"`
	ClearSchedule bool       `json:"clear_schedule"`
	DurationMin   *int       `json:"duration_min"`
	Location      *string    `json:"location"`
	Interviewers  *string    `json:"interviewers"`
	Outcome       *string    `json:"outcome"`
	Feedback      *string    `json:"feedback"`
}

func (in *RoundInput) validate() error {
	limits := map[string]int{"name": 120, "location": 500, "interviewers": 300, "feedback": 20000}
	for k, p := range map[string]*string{"name": in.Name, "location": in.Location, "interviewers": in.Interviewers, "feedback": in.Feedback} {
		if p != nil {
			v, err := clean(*p, limits[k], k)
			if err != nil {
				return err
			}
			*p = v
		}
	}
	if in.Name != nil && *in.Name == "" {
		return invalid("round name is required")
	}
	if in.Kind != nil && !roundKinds[*in.Kind] {
		return invalid("unknown round type %q", *in.Kind)
	}
	if in.Outcome != nil && !outcomes[*in.Outcome] {
		return invalid("unknown outcome %q", *in.Outcome)
	}
	if in.DurationMin != nil && (*in.DurationMin < 5 || *in.DurationMin > 600) {
		return invalid("duration must be 5–600 minutes")
	}
	return nil
}

const roundCols = `id, application_id, name, kind, scheduled_at, duration_min, location, interviewers, outcome, feedback`

func (s *Service) AddRound(ctx context.Context, appID int64, in RoundInput) (Round, error) {
	if in.Name == nil {
		n := ""
		in.Name = &n
	}
	if *in.Name == "" {
		var count int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM interview_rounds WHERE application_id=$1`, appID).Scan(&count); err != nil {
			return Round{}, err
		}
		n := fmt.Sprintf("Round %d", count+1)
		in.Name = &n
	}
	if err := in.validate(); err != nil {
		return Round{}, err
	}
	var r Round
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `INSERT INTO interview_rounds (application_id, name, kind, scheduled_at, duration_min, location, interviewers, outcome, feedback)
			VALUES ($1,$2,coalesce($3,'technical'),$4,coalesce($5,60),coalesce($6,''),coalesce($7,''),coalesce($8,'pending'),coalesce($9,''))
			RETURNING `+roundCols, appID, in.Name, in.Kind, in.ScheduledAt, in.DurationMin, in.Location, in.Interviewers, in.Outcome, in.Feedback).
			Scan(&r.ID, &r.ApplicationID, &r.Name, &r.Kind, &r.ScheduledAt, &r.DurationMin, &r.Location, &r.Interviewers, &r.Outcome, &r.Feedback)
		if err != nil {
			if strings.Contains(err.Error(), "foreign key") {
				return pgx.ErrNoRows
			}
			return err
		}
		// A scheduled round means we are interviewing (unless already further along).
		if r.ScheduledAt != nil {
			if _, err := tx.Exec(ctx, `UPDATE applications SET status='interviewing', updated_at=now(),
				applied_at = coalesce(applied_at, $2::date)
				WHERE id=$1 AND status IN ('wishlist','applied','screening')`, appID, s.now().Format("2006-01-02")); err != nil {
				return err
			}
		}
		return activity.Record(ctx, tx, "application", appID, "round_added", map[string]any{"round": r.Name})
	})
	return r, err
}

func (s *Service) UpdateRound(ctx context.Context, id int64, in RoundInput) (Round, error) {
	if err := in.validate(); err != nil {
		return Round{}, err
	}
	var r Round
	err := s.DB.QueryRow(ctx, `UPDATE interview_rounds SET name=coalesce($2,name), kind=coalesce($3,kind),
		scheduled_at = CASE WHEN $10 THEN NULL ELSE coalesce($4, scheduled_at) END, duration_min=coalesce($5,duration_min),
		location=coalesce($6,location), interviewers=coalesce($7,interviewers), outcome=coalesce($8,outcome), feedback=coalesce($9,feedback)
		WHERE id=$1 RETURNING `+roundCols, id, in.Name, in.Kind, in.ScheduledAt, in.DurationMin, in.Location, in.Interviewers, in.Outcome, in.Feedback, in.ClearSchedule).
		Scan(&r.ID, &r.ApplicationID, &r.Name, &r.Kind, &r.ScheduledAt, &r.DurationMin, &r.Location, &r.Interviewers, &r.Outcome, &r.Feedback)
	return r, err
}

func (s *Service) rounds(ctx context.Context, appID int64) ([]Round, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+roundCols+` FROM interview_rounds WHERE application_id=$1 ORDER BY scheduled_at NULLS LAST, id`, appID)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Round])
	if out == nil {
		out = []Round{}
	}
	return out, err
}

// --- offers ---

type Offer struct {
	ApplicationID int64     `json:"application_id"`
	Currency      string    `json:"currency"`
	Base          float64   `json:"base"`
	Variable      float64   `json:"variable"`
	JoiningBonus  float64   `json:"joining_bonus"`
	Equity        string    `json:"equity"`
	WorkMode      string    `json:"work_mode"`
	Location      string    `json:"location"`
	NoticePeriod  string    `json:"notice_period"`
	JoiningDate   *string   `json:"joining_date"`
	Deadline      *string   `json:"deadline"`
	Notes         string    `json:"notes"`
	UpdatedAt     time.Time `json:"updated_at"`
	// Derived
	FirstYear   float64 `json:"first_year"` // base + variable + joining bonus
	CompanyName string  `json:"company_name,omitempty"`
	Role        string  `json:"role,omitempty"`
	Status      string  `json:"status,omitempty"`
}

const offerSelect = `SELECT o.application_id, o.currency, o.base::float8, o.variable::float8, o.joining_bonus::float8, o.equity, o.work_mode,
	o.location, o.notice_period, to_char(o.joining_date, 'YYYY-MM-DD'), to_char(o.deadline, 'YYYY-MM-DD'), o.notes, o.updated_at,
	(o.base + o.variable + o.joining_bonus)::float8, c.name, a.role, a.status
	FROM offers o JOIN applications a ON a.id = o.application_id JOIN companies c ON c.id = a.company_id`

func scanOffer(row pgx.Row) (Offer, error) {
	var o Offer
	err := row.Scan(&o.ApplicationID, &o.Currency, &o.Base, &o.Variable, &o.JoiningBonus, &o.Equity, &o.WorkMode, &o.Location, &o.NoticePeriod,
		&o.JoiningDate, &o.Deadline, &o.Notes, &o.UpdatedAt, &o.FirstYear, &o.CompanyName, &o.Role, &o.Status)
	return o, err
}

func (s *Service) Offers(ctx context.Context) ([]Offer, error) {
	rows, err := s.DB.Query(ctx, offerSelect+` ORDER BY (o.base + o.variable + o.joining_bonus) DESC`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Offer, error) { return scanOffer(r) })
	if out == nil {
		out = []Offer{}
	}
	return out, err
}

type OfferInput struct {
	Currency     string  `json:"currency"`
	Base         float64 `json:"base"`
	Variable     float64 `json:"variable"`
	JoiningBonus float64 `json:"joining_bonus"`
	Equity       string  `json:"equity"`
	WorkMode     string  `json:"work_mode"`
	Location     string  `json:"location"`
	NoticePeriod string  `json:"notice_period"`
	JoiningDate  string  `json:"joining_date"`
	Deadline     string  `json:"deadline"`
	Notes        string  `json:"notes"`
}

// SaveOffer upserts the offer and moves the application to "offer" if it was earlier in the pipeline.
func (s *Service) SaveOffer(ctx context.Context, appID int64, in OfferInput) (Offer, error) {
	if in.Currency == "" {
		in.Currency = "INR"
	}
	in.Currency = strings.ToUpper(strings.TrimSpace(in.Currency))
	if len(in.Currency) != 3 {
		return Offer{}, invalid("currency must be a 3-letter code like INR")
	}
	if in.Base < 0 || in.Variable < 0 || in.JoiningBonus < 0 || in.Base > 1e12 {
		return Offer{}, invalid("amounts must be positive")
	}
	if in.WorkMode == "" {
		in.WorkMode = "onsite"
	}
	if in.WorkMode != "onsite" && in.WorkMode != "hybrid" && in.WorkMode != "remote" {
		return Offer{}, invalid("work mode must be onsite, hybrid or remote")
	}
	date := func(v, name string) (*string, error) {
		if v == "" {
			return nil, nil
		}
		if _, err := time.Parse("2006-01-02", v); err != nil {
			return nil, invalid("%s must be YYYY-MM-DD", name)
		}
		return &v, nil
	}
	jd, err := date(in.JoiningDate, "joining date")
	if err != nil {
		return Offer{}, err
	}
	dl, err := date(in.Deadline, "deadline")
	if err != nil {
		return Offer{}, err
	}
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO offers (application_id, currency, base, variable, joining_bonus, equity, work_mode, location, notice_period, joining_date, deadline, notes)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11::date,$12)
			ON CONFLICT (application_id) DO UPDATE SET currency=EXCLUDED.currency, base=EXCLUDED.base, variable=EXCLUDED.variable,
			  joining_bonus=EXCLUDED.joining_bonus, equity=EXCLUDED.equity, work_mode=EXCLUDED.work_mode, location=EXCLUDED.location,
			  notice_period=EXCLUDED.notice_period, joining_date=EXCLUDED.joining_date, deadline=EXCLUDED.deadline, notes=EXCLUDED.notes, updated_at=now()`,
			appID, in.Currency, in.Base, in.Variable, in.JoiningBonus, strings.TrimSpace(in.Equity), in.WorkMode, strings.TrimSpace(in.Location),
			strings.TrimSpace(in.NoticePeriod), jd, dl, strings.TrimSpace(in.Notes)); err != nil {
			if strings.Contains(err.Error(), "foreign key") {
				return pgx.ErrNoRows
			}
			return err
		}
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM applications WHERE id=$1`, appID).Scan(&status); err != nil {
			return err
		}
		if status != "offer" && !closedStatus(status) {
			return s.setStatus(ctx, tx, appID, "offer")
		}
		return nil
	})
	if err != nil {
		return Offer{}, err
	}
	return scanOffer(s.DB.QueryRow(ctx, offerSelect+` WHERE o.application_id=$1`, appID))
}

// --- resume file ---

var resumeTypes = map[string]string{
	"application/pdf": ".pdf",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
	"application/msword": ".doc",
}

func (s *Service) PutResume(ctx context.Context, appID int64, mime, name string, r io.Reader) error {
	if _, ok := resumeTypes[mime]; !ok {
		return invalid("resume must be PDF or Word")
	}
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 200 || strings.ContainsAny(name, "/\\\x00") {
		name = "resume" + resumeTypes[mime]
	}
	sha, _, err := s.Files.Put(ctx, s.DB, r, 10<<20)
	if err != nil {
		return invalid("resume too large (10 MB max)")
	}
	tag, err := s.DB.Exec(ctx, `UPDATE applications SET resume_sha256=$2, resume_name=$3, updated_at=now() WHERE id=$1`, appID, sha, name)
	if err == nil && tag.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	return err
}

func (s *Service) Resume(ctx context.Context, appID int64) (sha, name string, err error) {
	var p *string
	err = s.DB.QueryRow(ctx, `SELECT resume_sha256, resume_name FROM applications WHERE id=$1`, appID).Scan(&p, &name)
	if err == nil && p == nil {
		err = pgx.ErrNoRows
	}
	if err != nil {
		return "", "", err
	}
	return *p, name, nil
}

// --- detail ---

type Application struct {
	AppCard
	URL                string     `json:"url"`
	JDText             string     `json:"jd_text"`
	SalaryRange        string     `json:"salary_range"`
	RecruiterContactID *int64     `json:"recruiter_contact_id"`
	ResumeName         string     `json:"resume_name"`
	Notes              string     `json:"notes"`
	ClosedAt           *time.Time `json:"closed_at"`
}

type AppDetail struct {
	Application Application    `json:"application"`
	Rounds      []Round        `json:"rounds"`
	Offer       *Offer         `json:"offer"`
	Questions   []Question     `json:"questions"`
	Timeline    []TimelineItem `json:"timeline"`
}

func (s *Service) AppDetail(ctx context.Context, id int64) (*AppDetail, error) {
	c, err := s.card(ctx, id)
	if err != nil {
		return nil, err
	}
	d := &AppDetail{Application: Application{AppCard: c}}
	a := &d.Application
	if err := s.DB.QueryRow(ctx, `SELECT url, jd_text, salary_range, recruiter_contact_id, resume_name, notes, closed_at FROM applications WHERE id=$1`, id).
		Scan(&a.URL, &a.JDText, &a.SalaryRange, &a.RecruiterContactID, &a.ResumeName, &a.Notes, &a.ClosedAt); err != nil {
		return nil, err
	}
	if d.Rounds, err = s.rounds(ctx, id); err != nil {
		return nil, err
	}
	if o, err := scanOffer(s.DB.QueryRow(ctx, offerSelect+` WHERE o.application_id=$1`, id)); err == nil {
		d.Offer = &o
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if d.Questions, err = s.Questions(ctx, QuestionFilter{ApplicationID: id}); err != nil {
		return nil, err
	}
	items, err := s.interactions(ctx, "application_id", id)
	if err != nil {
		return nil, err
	}
	if a.RecruiterContactID != nil {
		if rc, err := s.Contact(ctx, *a.RecruiterContactID); err == nil {
			mi, err := s.mailItems(ctx, rc.Emails)
			if err != nil {
				return nil, err
			}
			items = append(items, mi...)
		}
	}
	for _, r := range d.Rounds {
		if r.ScheduledAt != nil {
			items = append(items, TimelineItem{Kind: "round", At: *r.ScheduledAt, Title: r.Name + " (" + strings.ReplaceAll(r.Kind, "_", " ") + ")", Body: r.Outcome, RefID: r.ID})
		}
	}
	d.Timeline = sortTimeline(items)
	return d, nil
}
