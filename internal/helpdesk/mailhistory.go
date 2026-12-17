package helpdesk

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
)

// MailQuery narrows MailHistory. Before is a keyset cursor: messages
// strictly older than (BeforeAt, BeforeID).
type MailQuery struct {
	Direction string // "" (both), "in" or "out"
	Query     string // words in the subject or text
	BeforeAt  *time.Time
	BeforeID  int64
	Limit     int
}

// MailItem is one email exchanged with a person, for their history.
type MailItem struct {
	MessageID     int64     `json:"message_id"`
	TicketID      int64     `json:"ticket_id"`
	TicketSubject string    `json:"ticket_subject"`
	TicketStatus  string    `json:"ticket_status"`
	Direction     string    `json:"direction"`
	Subject       string    `json:"subject"`
	Snippet       string    `json:"snippet"`
	FromName      string    `json:"from_name"`
	FromEmail     string    `json:"from_email"`
	To            []Address `json:"to"`
	Mailbox       string    `json:"mailbox"`
	SentAt        time.Time `json:"sent_at"`
}

// MailStats sums up the email with a person.
type MailStats struct {
	Received int        `json:"received"`
	Sent     int        `json:"sent"`
	Tickets  int        `json:"tickets"`
	First    *time.Time `json:"first"`
	Last     *time.Time `json:"last"`
}

// mailWithSQL matches emails from or to the addresses in $1 on live tickets
// the caller may open ($2: allowed projects, NULL = all).
const mailWithSQL = `m.direction IN ('in','out') AND m.kind <> 'logged' AND t.deleted_at IS NULL AND ($2::bigint[] IS NULL OR t.project_id = ANY($2))
	AND (lower(m.from_email) = ANY($1)
	 OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(m.to_addrs, '[]') || coalesce(m.cc_addrs, '[]')) a WHERE lower(a->>'email') = ANY($1)))`

// mailOpen reports whether the caller can read tickets at all; without the
// Tickets module a person's emails stay hidden.
func mailOpen(ctx context.Context, emails []string) bool {
	return len(emails) > 0 && access.From(ctx).Can(access.Tickets)
}

func lowerAll(in []string) []string {
	out := make([]string, 0, len(in))
	for _, e := range in {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" {
			out = append(out, e)
		}
	}
	return out
}

// MailHistory lists emails from or to any of the addresses, newest first.
func (s *Service) MailHistory(ctx context.Context, emails []string, q MailQuery) ([]MailItem, error) {
	emails = lowerAll(emails)
	if !mailOpen(ctx, emails) {
		return []MailItem{}, nil
	}
	if q.Limit <= 0 || q.Limit > 100 {
		q.Limit = 30
	}
	args := []any{emails, scopeArg(ctx)}
	arg := func(v any) string { args = append(args, v); return "$" + strconv.Itoa(len(args)) }
	where := mailWithSQL
	if q.Direction == "in" || q.Direction == "out" {
		where += " AND m.direction = " + arg(q.Direction)
	}
	if w := strings.TrimSpace(q.Query); w != "" {
		p := arg(w)
		where += " AND (m.search @@ websearch_to_tsquery('simple', " + p + ") OR m.subject ILIKE '%' || " + p + " || '%')"
	}
	if q.BeforeAt != nil {
		where += " AND (m.sent_at, m.id) < (" + arg(*q.BeforeAt) + ", " + arg(q.BeforeID) + ")"
	}
	rows, err := s.DB.Query(ctx, `SELECT m.id, m.ticket_id, coalesce(nullif(t.subject, ''), '(no subject)'), t.status, m.direction,
		coalesce(m.subject, ''), left(regexp_replace(split_part(coalesce(m.text_body, ''), E'\n-- \n', 1), '\s+', ' ', 'g'), 300),
		coalesce(m.from_name, ''), coalesce(m.from_email, ''), coalesce(m.to_addrs, '[]'), mb.email, m.sent_at
		FROM messages m JOIN tickets t ON t.id = m.ticket_id JOIN mailboxes mb ON mb.id = m.mailbox_id
		WHERE `+where+` ORDER BY m.sent_at DESC, m.id DESC LIMIT `+arg(q.Limit), args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[MailItem])
	if out == nil {
		out = []MailItem{}
	}
	return out, err
}

// MailStats counts the email with the addresses (same rules as MailHistory).
func (s *Service) MailStats(ctx context.Context, emails []string) (MailStats, error) {
	var st MailStats
	emails = lowerAll(emails)
	if !mailOpen(ctx, emails) {
		return st, nil
	}
	err := s.DB.QueryRow(ctx, `SELECT count(*) FILTER (WHERE m.direction='in'), count(*) FILTER (WHERE m.direction='out'),
		count(DISTINCT m.ticket_id), min(m.sent_at), max(m.sent_at)
		FROM messages m JOIN tickets t ON t.id = m.ticket_id WHERE `+mailWithSQL, emails, scopeArg(ctx)).
		Scan(&st.Received, &st.Sent, &st.Tickets, &st.First, &st.Last)
	return st, err
}
