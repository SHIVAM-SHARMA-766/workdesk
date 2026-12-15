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

// --- calendar ---

type Event struct {
	UID    string    `json:"uid"`
	Kind   string    `json:"kind"` // due
	Title  string    `json:"title"`
	Start  time.Time `json:"start"`
	End    time.Time `json:"end"`
	AllDay bool      `json:"all_day"`
	Where  string    `json:"where,omitempty"`
	Href   string    `json:"href"`
}

// Events lists the calendar between from and to: task due dates.
func (s *Service) Events(ctx context.Context, from, to time.Time) ([]Event, error) {
	out := []Event{}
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
	return out, nil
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
	return s.resolve(ctx, `SELECT name FROM contacts WHERE id=$1`, id, "/contacts/people/"+strconv.FormatInt(id, 10), "contact")
}

func (s *Service) ResolveCompany(ctx context.Context, id int64) (string, string, error) {
	return s.resolve(ctx, `SELECT name FROM companies WHERE id=$1`, id, "/contacts/companies/"+strconv.FormatInt(id, 10), "company")
}

func (s *Service) Search(ctx context.Context, q string, limit int) ([]search.Result, error) {
	tq := search.PrefixQuery(q)
	if tq == "" {
		return nil, nil
	}
	rows, err := s.DB.Query(ctx, `
		SELECT 'contact', x.id, x.name, coalesce(c.name, '') || CASE WHEN x.title <> '' THEN CASE WHEN c.name IS NULL THEN '' ELSE ' · ' END || x.title ELSE '' END,
		       coalesce((SELECT string_agg(e.email, ', ' ORDER BY e.email ILIKE $2 || '%' DESC, e.email) FROM contact_emails e WHERE e.contact_id = x.id), ''),
		       '/contacts/people/' || x.id, ts_rank(x.search, to_tsquery('simple', $1)) + 0.3
		FROM contacts x LEFT JOIN companies c ON c.id = x.company_id
		WHERE x.search @@ to_tsquery('simple', $1) OR EXISTS (SELECT 1 FROM contact_emails e WHERE e.contact_id = x.id AND e.email ILIKE $2 || '%')
		UNION ALL
		SELECT 'company', co.id, co.name, co.domain,
		       CASE (SELECT count(*) FROM contacts x WHERE x.company_id = co.id) WHEN 0 THEN '' WHEN 1 THEN '1 person' ELSE (SELECT count(*) FROM contacts x WHERE x.company_id = co.id) || ' people' END,
		       '/contacts/companies/' || co.id, ts_rank(co.search, to_tsquery('simple', $1)) + 0.3
		FROM companies co WHERE co.search @@ to_tsquery('simple', $1)
		ORDER BY 7 DESC LIMIT $3`, tq, strings.TrimSpace(q), limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (search.Result, error) {
		var res search.Result
		err := r.Scan(&res.Type, &res.ID, &res.Title, &res.Meta, &res.Snippet, &res.Href, &res.Rank)
		return res, err
	})
}
