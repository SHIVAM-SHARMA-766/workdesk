package crm

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
)

// HistoryItem is one entry in a person's or company's communication
// history: an email (with its ticket) or a logged note, call, meeting or
// message.
type HistoryItem struct {
	Kind     string    `json:"kind"` // email_in | email_out | note | call | meeting | message
	At       time.Time `json:"at"`
	ID       int64     `json:"id"` // message id (emails) or interaction id
	Editable bool      `json:"editable"`
	Body     string    `json:"body,omitempty"` // a logged entry's text
	// Logged entries only: who logged it and when it was last edited.
	By     string     `json:"by,omitempty"`
	Edited *time.Time `json:"edited,omitempty"`
	// Emails only.
	Mail *helpdesk.MailItem `json:"mail,omitempty"`
}

// History is one page of history, newest first, and a summary.
type History struct {
	Items   []HistoryItem      `json:"items"`
	Next    string             `json:"next,omitempty"` // cursor for older entries
	Mail    helpdesk.MailStats `json:"mail"`
	Logged  int                `json:"logged"`
	Emails  []string           `json:"emails"` // addresses the emails were matched on
	Filters HistoryQuery       `json:"filters"`
}

// HistoryQuery: Type is "" (all), "email", "in", "out" or "log" (notes,
// calls, meetings, messages); Before is the cursor from a previous page.
type HistoryQuery struct {
	Type   string `json:"type"`
	Query  string `json:"q"`
	Before string `json:"-"`
	Limit  int    `json:"-"`
}

// cursor: entries strictly older than (at, src, id); src orders an email
// (1) after a logged entry (0) at the same instant.
type cursor struct {
	at  time.Time
	src int
	id  int64
}

func (c cursor) String() string {
	return base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf("%d.%d.%d", c.at.UnixNano(), c.src, c.id)))
}

func parseCursor(s string) (*cursor, bool) {
	if s == "" {
		return nil, true
	}
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return nil, false
	}
	p := strings.Split(string(b), ".")
	if len(p) != 3 {
		return nil, false
	}
	ns, e1 := strconv.ParseInt(p[0], 10, 64)
	src, e2 := strconv.Atoi(p[1])
	id, e3 := strconv.ParseInt(p[2], 10, 64)
	if e1 != nil || e2 != nil || e3 != nil || (src != 0 && src != 1) {
		return nil, false
	}
	return &cursor{time.Unix(0, ns).UTC(), src, id}, true
}

func (it HistoryItem) key() cursor {
	src := 0
	if it.Mail != nil {
		src = 1
	}
	return cursor{it.At, src, it.ID}
}

// newer orders entries newest first (ties: email before logged, then id).
func newer(a, b cursor) bool {
	if !a.at.Equal(b.at) {
		return a.at.After(b.at)
	}
	if a.src != b.src {
		return a.src > b.src
	}
	return a.id > b.id
}

// ContactHistory is everything exchanged with one contact.
func (s *Service) ContactHistory(ctx context.Context, id int64, q HistoryQuery) (*History, error) {
	c, err := s.Contact(ctx, id)
	if err != nil {
		return nil, err
	}
	return s.history(ctx, `i.contact_id = $1`, id, c.Emails, q)
}

// CompanyHistory is everything exchanged with a company's people, plus
// what was logged on the company itself.
func (s *Service) CompanyHistory(ctx context.Context, id int64, q HistoryQuery) (*History, error) {
	if _, err := s.Company(ctx, id); err != nil {
		return nil, err
	}
	var emails []string
	rows, err := s.DB.Query(ctx, `SELECT DISTINCT lower(e.email) FROM contact_emails e JOIN contacts c ON c.id = e.contact_id WHERE c.company_id = $1`, id)
	if err != nil {
		return nil, err
	}
	if emails, err = pgx.CollectRows(rows, pgx.RowTo[string]); err != nil {
		return nil, err
	}
	return s.history(ctx, `(i.company_id = $1 OR i.contact_id IN (SELECT id FROM contacts WHERE company_id = $1))`, id, emails, q)
}

func (s *Service) history(ctx context.Context, where string, id int64, emails []string, q HistoryQuery) (*History, error) {
	switch q.Type {
	case "", "email", "in", "out", "log":
	default:
		return nil, invalid("type must be email, in, out or log")
	}
	q.Query = strings.TrimSpace(q.Query)
	if len([]rune(q.Query)) > 200 {
		return nil, invalid("search is too long")
	}
	if q.Limit <= 0 || q.Limit > 100 {
		q.Limit = 30
	}
	before, ok := parseCursor(q.Before)
	if !ok {
		return nil, invalid("bad cursor")
	}
	if emails == nil {
		emails = []string{}
	}
	h := &History{Items: []HistoryItem{}, Emails: emails, Filters: q}
	var err error
	if s.Mail != nil {
		if h.Mail, err = s.Mail.MailStats(ctx, emails); err != nil {
			return nil, err
		}
	}
	if err = s.DB.QueryRow(ctx, `SELECT count(*) FROM interactions i WHERE `+where, id).Scan(&h.Logged); err != nil {
		return nil, err
	}

	// One more than a page from each source, then merge.
	var items []HistoryItem
	if q.Type != "log" && s.Mail != nil {
		mq := helpdesk.MailQuery{Query: q.Query, Limit: q.Limit + 1}
		if q.Type == "in" || q.Type == "out" {
			mq.Direction = q.Type
		}
		if before != nil {
			at, mid := before.at, before.id
			// Same instant: emails sort before logged entries, so after a
			// logged cursor every email at that instant was already shown.
			if before.src == 0 {
				mid = 0
			}
			mq.BeforeAt, mq.BeforeID = &at, mid
		}
		mail, err := s.Mail.MailHistory(ctx, emails, mq)
		if err != nil {
			return nil, err
		}
		for i := range mail {
			m := mail[i]
			kind := "email_in"
			if m.Direction == "out" {
				kind = "email_out"
			}
			items = append(items, HistoryItem{Kind: kind, At: m.SentAt, ID: m.MessageID, Mail: &m})
		}
	}
	if q.Type == "" || q.Type == "log" {
		args := []any{id}
		arg := func(v any) string { args = append(args, v); return "$" + strconv.Itoa(len(args)) }
		cond := where
		if q.Query != "" {
			cond += " AND i.body ILIKE '%' || " + arg(q.Query) + " || '%'"
		}
		if before != nil {
			if before.src == 1 {
				// An email cursor: logged entries at that instant are older.
				cond += " AND i.at <= " + arg(before.at)
			} else {
				cond += " AND (i.at, i.id) < (" + arg(before.at) + ", " + arg(before.id) + ")"
			}
		}
		rows, err := s.DB.Query(ctx, `SELECT i.id, i.kind, i.body, i.at, i.updated_at,
			coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = i.created_by), '') FROM interactions i WHERE `+cond+
			` ORDER BY i.at DESC, i.id DESC LIMIT `+arg(q.Limit+1), args...)
		if err != nil {
			return nil, err
		}
		logged, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (HistoryItem, error) {
			var it HistoryItem
			err := r.Scan(&it.ID, &it.Kind, &it.Body, &it.At, &it.Edited, &it.By)
			it.Editable = true
			return it, err
		})
		if err != nil {
			return nil, err
		}
		items = append(items, logged...)
	}
	sort.SliceStable(items, func(i, j int) bool { return newer(items[i].key(), items[j].key()) })
	if len(items) > q.Limit {
		items = items[:q.Limit]
		h.Next = items[len(items)-1].key().String()
	}
	h.Items = append(h.Items, items...)
	return h, nil
}

func historyQuery(v url.Values) HistoryQuery {
	n, _ := strconv.Atoi(v.Get("limit"))
	return HistoryQuery{Type: v.Get("type"), Query: v.Get("q"), Before: v.Get("before"), Limit: n}
}

func (h *Handler) contactHistory(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, _ none) (any, error) {
		return h.Svc.ContactHistory(ctx, id, historyQuery(r.URL.Query()))
	})(w, r)
}

func (h *Handler) companyHistory(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, _ none) (any, error) {
		return h.Svc.CompanyHistory(ctx, id, historyQuery(r.URL.Query()))
	})(w, r)
}
