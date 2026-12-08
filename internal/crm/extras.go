package crm

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
)

// --- question bank ---

type Question struct {
	ID            int64     `json:"id"`
	CompanyID     *int64    `json:"company_id"`
	CompanyName   string    `json:"company_name"`
	ApplicationID *int64    `json:"application_id"`
	RoundID       *int64    `json:"round_id"`
	Topic         string    `json:"topic"`
	Question      string    `json:"question"`
	MyAnswer      string    `json:"my_answer"`
	BetterAnswer  string    `json:"better_answer"`
	Confidence    int       `json:"confidence"`
	UpdatedAt     time.Time `json:"updated_at"`
}

type QuestionFilter struct {
	Query         string
	CompanyID     int64
	ApplicationID int64
	Topic         string
}

const questionSelect = `SELECT q.id, q.company_id, coalesce(c.name, ''), q.application_id, q.round_id, q.topic, q.question, q.my_answer,
	q.better_answer, q.confidence, q.updated_at FROM questions q LEFT JOIN companies c ON c.id = q.company_id`

func (s *Service) Questions(ctx context.Context, f QuestionFilter) ([]Question, error) {
	tq := search.PrefixQuery(f.Query)
	rows, err := s.DB.Query(ctx, questionSelect+` WHERE ($1 = '' OR q.search @@ to_tsquery('simple', $1))
		AND ($2 = 0 OR q.company_id = $2) AND ($3 = 0 OR q.application_id = $3) AND ($4 = '' OR lower(q.topic) = lower($4))
		ORDER BY q.confidence, q.updated_at DESC LIMIT 500`, tq, f.CompanyID, f.ApplicationID, strings.TrimSpace(f.Topic))
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Question])
	if out == nil {
		out = []Question{}
	}
	return out, err
}

func (s *Service) Topics(ctx context.Context) ([]string, error) {
	rows, err := s.DB.Query(ctx, `SELECT DISTINCT topic FROM questions WHERE topic <> '' ORDER BY topic`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if out == nil {
		out = []string{}
	}
	return out, err
}

type QuestionInput struct {
	CompanyID     *int64  `json:"company_id"`
	ApplicationID *int64  `json:"application_id"`
	RoundID       *int64  `json:"round_id"`
	Topic         *string `json:"topic"`
	Question      *string `json:"question"`
	MyAnswer      *string `json:"my_answer"`
	BetterAnswer  *string `json:"better_answer"`
	Confidence    *int    `json:"confidence"`
}

func (s *Service) SaveQuestion(ctx context.Context, id int64, in QuestionInput) (Question, error) {
	limits := map[string]int{"topic": 60, "question": 2000, "my_answer": 20000, "better_answer": 20000}
	for k, p := range map[string]*string{"topic": in.Topic, "question": in.Question, "my_answer": in.MyAnswer, "better_answer": in.BetterAnswer} {
		if p != nil {
			v, err := clean(*p, limits[k], k)
			if err != nil {
				return Question{}, err
			}
			*p = v
		}
	}
	if (id == 0 && (in.Question == nil || *in.Question == "")) || (in.Question != nil && *in.Question == "") {
		return Question{}, invalid("question is required")
	}
	if in.Confidence != nil && (*in.Confidence < 0 || *in.Confidence > 5) {
		return Question{}, invalid("confidence is 0–5")
	}
	// Questions asked in an application inherit its company.
	if in.ApplicationID != nil && *in.ApplicationID != 0 && in.CompanyID == nil {
		var cid int64
		if err := s.DB.QueryRow(ctx, `SELECT company_id FROM applications WHERE id=$1`, *in.ApplicationID).Scan(&cid); err != nil {
			return Question{}, invalid("application not found")
		}
		in.CompanyID = &cid
	}
	var err error
	if id == 0 {
		err = s.DB.QueryRow(ctx, `INSERT INTO questions (company_id, application_id, round_id, topic, question, my_answer, better_answer, confidence)
			VALUES ($1,$2,$3,coalesce($4,''),$5,coalesce($6,''),coalesce($7,''),coalesce($8,0)) RETURNING id`,
			in.CompanyID, in.ApplicationID, in.RoundID, in.Topic, in.Question, in.MyAnswer, in.BetterAnswer, in.Confidence).Scan(&id)
	} else {
		var tag interface{ RowsAffected() int64 }
		tag, err = s.DB.Exec(ctx, `UPDATE questions SET company_id=coalesce($2,company_id), application_id=coalesce($3,application_id),
			round_id=coalesce($4,round_id), topic=coalesce($5,topic), question=coalesce($6,question), my_answer=coalesce($7,my_answer),
			better_answer=coalesce($8,better_answer), confidence=coalesce($9,confidence), updated_at=now() WHERE id=$1`,
			id, in.CompanyID, in.ApplicationID, in.RoundID, in.Topic, in.Question, in.MyAnswer, in.BetterAnswer, in.Confidence)
		if err == nil && tag.RowsAffected() == 0 {
			err = pgx.ErrNoRows
		}
	}
	if err != nil {
		if strings.Contains(err.Error(), "foreign key") {
			return Question{}, invalid("company, application or round not found")
		}
		return Question{}, err
	}
	var q Question
	row := s.DB.QueryRow(ctx, questionSelect+` WHERE q.id=$1`, id)
	err = row.Scan(&q.ID, &q.CompanyID, &q.CompanyName, &q.ApplicationID, &q.RoundID, &q.Topic, &q.Question, &q.MyAnswer, &q.BetterAnswer, &q.Confidence, &q.UpdatedAt)
	return q, err
}

// --- calendar ---

type Event struct {
	UID    string    `json:"uid"`
	Kind   string    `json:"kind"` // interview | follow_up | due | offer_deadline
	Title  string    `json:"title"`
	Start  time.Time `json:"start"`
	End    time.Time `json:"end"`
	AllDay bool      `json:"all_day"`
	Where  string    `json:"where,omitempty"`
	Href   string    `json:"href"`
}

func (s *Service) Events(ctx context.Context, from, to time.Time) ([]Event, error) {
	var out []Event
	rows, err := s.DB.Query(ctx, `SELECT r.id, r.name, r.kind, r.scheduled_at, r.duration_min, r.location, r.interviewers, a.id, a.role, c.name, r.outcome
		FROM interview_rounds r JOIN applications a ON a.id = r.application_id JOIN companies c ON c.id = a.company_id
		WHERE r.scheduled_at BETWEEN $1 AND $2 AND r.outcome <> 'cancelled' ORDER BY r.scheduled_at`, from, to)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var (
			rid, aid                                    int64
			name, kind, where, who, role, comp, outcome string
			at                                          time.Time
			dur                                         int
		)
		if err := rows.Scan(&rid, &name, &kind, &at, &dur, &where, &who, &aid, &role, &comp, &outcome); err != nil {
			rows.Close()
			return nil, err
		}
		title := fmt.Sprintf("Interview: %s, %s (%s)", comp, role, name)
		if who != "" {
			title += " with " + who
		}
		out = append(out, Event{UID: fmt.Sprintf("round-%d", rid), Kind: "interview", Title: title, Start: at, End: at.Add(time.Duration(dur) * time.Minute),
			Where: where, Href: fmt.Sprintf("/contacts/pipeline?app=%d", aid)})
	}
	rows.Close()
	rows, err = s.DB.Query(ctx, `SELECT a.id, a.role, c.name, a.follow_up_at FROM applications a JOIN companies c ON c.id = a.company_id
		WHERE a.follow_up_at BETWEEN $1 AND $2 AND a.closed_at IS NULL`, from, to)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id int64
		var role, comp string
		var at time.Time
		if err := rows.Scan(&id, &role, &comp, &at); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, Event{UID: fmt.Sprintf("followup-%d", id), Kind: "follow_up", Title: "Follow up: " + comp + ", " + role, Start: at, End: at.Add(15 * time.Minute),
			Href: fmt.Sprintf("/contacts/pipeline?app=%d", id)})
	}
	rows.Close()
	rows, err = s.DB.Query(ctx, `SELECT a.id, a.role, c.name, o.deadline FROM offers o JOIN applications a ON a.id = o.application_id
		JOIN companies c ON c.id = a.company_id WHERE o.deadline BETWEEN $1::date AND $2::date`, from, to)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id int64
		var role, comp string
		var d time.Time
		if err := rows.Scan(&id, &role, &comp, &d); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, Event{UID: fmt.Sprintf("offer-%d", id), Kind: "offer_deadline", Title: "Offer deadline: " + comp + ", " + role,
			Start: d, End: d.AddDate(0, 0, 1), AllDay: true, Href: fmt.Sprintf("/contacts/pipeline?app=%d", id)})
	}
	rows.Close()
	if s.Due != nil {
		due, err := s.Due.DueBetween(ctx, from.Format("2006-01-02"), to.Format("2006-01-02"))
		if err != nil {
			return nil, err
		}
		for _, d := range due {
			day, _ := time.Parse("2006-01-02", d.Due)
			out = append(out, Event{UID: fmt.Sprintf("issue-%d", d.ID), Kind: "due", Title: "Due: " + d.Key + " " + d.Title, Start: day, End: day.AddDate(0, 0, 1), AllDay: true, Href: d.Href})
		}
	}
	if out == nil {
		out = []Event{}
	}
	return out, nil
}

// Upcoming feeds My Day: interviews in the next 14 days and follow-ups due by tomorrow.
func (s *Service) Upcoming(ctx context.Context) ([]Event, error) {
	now := s.now()
	ev, err := s.Events(ctx, now.Add(-2*time.Hour), now.AddDate(0, 0, 14))
	if err != nil {
		return nil, err
	}
	out := []Event{}
	for _, e := range ev {
		if e.Kind == "interview" || (e.Kind == "follow_up" && e.Start.Before(now.AddDate(0, 0, 1))) || e.Kind == "offer_deadline" {
			out = append(out, e)
		}
	}
	// Overdue follow-ups (before the window) matter most.
	rows, err := s.DB.Query(ctx, `SELECT a.id, a.role, c.name, a.follow_up_at FROM applications a JOIN companies c ON c.id = a.company_id
		WHERE a.follow_up_at < $1 AND a.closed_at IS NULL ORDER BY a.follow_up_at`, now.Add(-2*time.Hour))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var overdue []Event
	for rows.Next() {
		var id int64
		var role, comp string
		var at time.Time
		if err := rows.Scan(&id, &role, &comp, &at); err != nil {
			return nil, err
		}
		overdue = append(overdue, Event{UID: fmt.Sprintf("followup-%d", id), Kind: "follow_up", Title: "Follow up (overdue): " + comp + ", " + role,
			Start: at, End: at, Href: fmt.Sprintf("/contacts/pipeline?app=%d", id)})
	}
	res := append(overdue, out...)
	if res == nil {
		res = []Event{} // never JSON null: the UI calls .find on it
	}
	return res, rows.Err()
}

// ICS feed: private, token-gated, read-only.

func hashToken(t string) []byte { h := sha256.Sum256([]byte(t)); return h[:] }

func (s *Service) RotateFeed(ctx context.Context) (string, error) {
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE calendar_feeds SET revoked_at=now() WHERE revoked_at IS NULL`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO calendar_feeds (token_hash) VALUES ($1)`, hashToken(token))
		return err
	})
	if err != nil {
		return "", err
	}
	return strings.TrimRight(s.PublicURL, "/") + "/cal/" + token + ".ics", nil
}

func (s *Service) RevokeFeed(ctx context.Context) error {
	_, err := s.DB.Exec(ctx, `UPDATE calendar_feeds SET revoked_at=now() WHERE revoked_at IS NULL`)
	return err
}

type FeedStatus struct {
	Active     bool       `json:"active"`
	CreatedAt  *time.Time `json:"created_at"`
	LastUsedAt *time.Time `json:"last_used_at"`
}

func (s *Service) Feed(ctx context.Context) (FeedStatus, error) {
	var f FeedStatus
	err := s.DB.QueryRow(ctx, `SELECT created_at, last_used_at FROM calendar_feeds WHERE revoked_at IS NULL ORDER BY id DESC LIMIT 1`).Scan(&f.CreatedAt, &f.LastUsedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return f, nil
	}
	f.Active = err == nil
	return f, err
}

func icsEscape(s string) string {
	return strings.NewReplacer(`\`, `\\`, ";", `\;`, ",", `\,`, "\r\n", `\n`, "\n", `\n`).Replace(s)
}

// fold splits content lines at 75 octets (RFC 5545 §3.1) without breaking UTF-8.
func fold(line string) string {
	var b strings.Builder
	n := 0
	for _, r := range line {
		l := len(string(r))
		if n+l > 75 {
			b.WriteString("\r\n ")
			n = 1
		}
		b.WriteRune(r)
		n += l
	}
	b.WriteString("\r\n")
	return b.String()
}

func (s *Service) ICS(events []Event, now time.Time) string {
	var b strings.Builder
	w := func(l string) { b.WriteString(fold(l)) }
	w("BEGIN:VCALENDAR")
	w("VERSION:2.0")
	w("PRODID:-//workdesk//calendar//EN")
	w("CALSCALE:GREGORIAN")
	w("METHOD:PUBLISH")
	w("X-WR-CALNAME:workdesk")
	w("X-PUBLISHED-TTL:PT1H")
	stamp := now.UTC().Format("20060102T150405Z")
	base := strings.TrimRight(s.PublicURL, "/")
	for _, e := range events {
		w("BEGIN:VEVENT")
		w("UID:" + e.UID + "@workdesk")
		w("DTSTAMP:" + stamp)
		if e.AllDay {
			w("DTSTART;VALUE=DATE:" + e.Start.Format("20060102"))
			w("DTEND;VALUE=DATE:" + e.End.Format("20060102"))
		} else {
			w("DTSTART:" + e.Start.UTC().Format("20060102T150405Z"))
			w("DTEND:" + e.End.UTC().Format("20060102T150405Z"))
		}
		w("SUMMARY:" + icsEscape(e.Title))
		if e.Where != "" {
			w("LOCATION:" + icsEscape(e.Where))
		}
		w("URL:" + base + e.Href)
		w("DESCRIPTION:" + icsEscape("Open in workdesk: "+base+e.Href))
		if e.Kind == "interview" {
			w("BEGIN:VALARM")
			w("ACTION:DISPLAY")
			w("DESCRIPTION:" + icsEscape(e.Title))
			w("TRIGGER:-PT30M")
			w("END:VALARM")
		}
		w("END:VEVENT")
	}
	w("END:VCALENDAR")
	return b.String()
}

// ServeICS answers GET /cal/{token}.ics. Unknown or revoked tokens get 404.
func (s *Service) ServeICS(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("file")
	token := strings.TrimSuffix(name, ".ics")
	if token == name || len(token) < 20 || len(token) > 64 {
		http.NotFound(w, r)
		return
	}
	var id int64
	if err := s.DB.QueryRow(r.Context(), `SELECT id FROM calendar_feeds WHERE token_hash=$1 AND revoked_at IS NULL`, hashToken(token)).Scan(&id); err != nil {
		http.NotFound(w, r)
		return
	}
	_, _ = s.DB.Exec(r.Context(), `UPDATE calendar_feeds SET last_used_at=now() WHERE id=$1`, id)
	now := s.now()
	ev, err := s.Events(r.Context(), now.AddDate(0, 0, -60), now.AddDate(0, 0, 365))
	if err != nil {
		http.Error(w, "error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("X-Robots-Tag", "noindex")
	_, _ = w.Write([]byte(s.ICS(ev, now)))
}

// --- entity resolvers & search ---

func (s *Service) resolve(ctx context.Context, sql string, id int64, href string, typ string) (string, string, error) {
	var label string
	err := s.DB.QueryRow(ctx, sql, id).Scan(&label)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", fmt.Errorf("%s %d: %w", typ, id, entity.ErrNotFound)
	}
	return label, href, err
}

func (s *Service) ResolveContact(ctx context.Context, id int64) (string, string, error) {
	return s.resolve(ctx, `SELECT name FROM contacts WHERE id=$1`, id, "/contacts/people?contact="+strconv.FormatInt(id, 10), "contact")
}

func (s *Service) ResolveCompany(ctx context.Context, id int64) (string, string, error) {
	return s.resolve(ctx, `SELECT name FROM companies WHERE id=$1`, id, "/contacts/companies?company="+strconv.FormatInt(id, 10), "company")
}

func (s *Service) ResolveApplication(ctx context.Context, id int64) (string, string, error) {
	return s.resolve(ctx, `SELECT c.name || ': ' || a.role FROM applications a JOIN companies c ON c.id = a.company_id WHERE a.id=$1`, id,
		"/contacts/pipeline?app="+strconv.FormatInt(id, 10), "application")
}

func (s *Service) Search(ctx context.Context, q string, limit int) ([]search.Result, error) {
	tq := search.PrefixQuery(q)
	if tq == "" {
		return nil, nil
	}
	rows, err := s.DB.Query(ctx, `
		SELECT 'contact', x.id, x.name, coalesce(c.name, '') || CASE WHEN x.title <> '' THEN ' · ' || x.title ELSE '' END,
		       '/contacts/people?contact=' || x.id, ts_rank(x.search, to_tsquery('simple', $1)) + 0.3
		FROM contacts x LEFT JOIN companies c ON c.id = x.company_id
		WHERE x.search @@ to_tsquery('simple', $1) OR EXISTS (SELECT 1 FROM contact_emails e WHERE e.contact_id = x.id AND e.email ILIKE $2 || '%')
		UNION ALL
		SELECT 'company', id, name, domain, '/contacts/companies?company=' || id, ts_rank(search, to_tsquery('simple', $1)) + 0.3
		FROM companies WHERE search @@ to_tsquery('simple', $1)
		UNION ALL
		SELECT 'application', a.id, c.name || ': ' || a.role, a.status, '/contacts/pipeline?app=' || a.id, ts_rank(a.search, to_tsquery('simple', $1)) + 0.2
		FROM applications a JOIN companies c ON c.id = a.company_id WHERE a.search @@ to_tsquery('simple', $1) OR c.search @@ to_tsquery('simple', $1)
		UNION ALL
		SELECT 'question', id, left(question, 140), topic, '/contacts/questions?id=' || id, ts_rank(search, to_tsquery('simple', $1))
		FROM questions WHERE search @@ to_tsquery('simple', $1)
		ORDER BY 6 DESC LIMIT $3`, tq, strings.TrimSpace(q), limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		err := r.Scan(&res.Type, &res.ID, &res.Title, &res.Snippet, &res.Href, &res.Rank)
		return res, err
	})
}
