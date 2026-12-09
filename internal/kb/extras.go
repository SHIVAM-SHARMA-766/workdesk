package kb

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
)

// Daily returns the journal page for a date (YYYY-MM-DD, default today),
// creating it from the daily template on first open.
func (s *Service) Daily(ctx context.Context, date string) (Page, error) {
	if _, journal := spaceScope(ctx); !journal {
		return Page{}, invalid("the journal is not turned on for your account")
	}
	if date == "" {
		date = s.now().Format("2006-01-02")
	}
	d, err := time.Parse("2006-01-02", date)
	if err != nil {
		return Page{}, invalid("date must be YYYY-MM-DD")
	}
	uid := access.User(ctx)
	if p, err := scanPage(s.DB.QueryRow(ctx, `SELECT `+pageCols+` FROM pages WHERE daily_date=$1::date AND owner_id IS NOT DISTINCT FROM nullif($2::bigint, 0)`, date, uid)); err == nil {
		return p, nil
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return Page{}, err
	}
	journal, err := s.spaceOfKind(ctx, "journal")
	if err != nil {
		return Page{}, err
	}
	title := d.Format("2006-01-02 Monday")
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		id, err = s.insertPage(ctx, tx, journal, nil, title, dailyTemplate, &date, "")
		return err
	})
	if err != nil {
		// Two tabs opening today at once: the unique index makes one lose; return the winner.
		if strings.Contains(err.Error(), "pages_daily_key") {
			return scanPage(s.DB.QueryRow(ctx, `SELECT `+pageCols+` FROM pages WHERE daily_date=$1::date AND owner_id IS NOT DISTINCT FROM nullif($2::bigint, 0)`, date, uid))
		}
		return Page{}, err
	}
	return s.Page(ctx, id)
}

type ClipInput struct {
	URL       string `json:"url"`
	Title     string `json:"title"`
	Selection string `json:"selection"`
	Note      string `json:"note"`
}

// Clip saves a web page reference (and any selected text) to the Clipped space.
func (s *Service) Clip(ctx context.Context, in ClipInput) (Page, error) {
	u, err := url.Parse(strings.TrimSpace(in.URL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return Page{}, invalid("a valid http(s) URL is required")
	}
	title := strings.Join(strings.Fields(strings.NewReplacer("[", "(", "]", ")", "|", "-").Replace(in.Title)), " ")
	if title == "" {
		title = u.Host + u.Path
	}
	if r := []rune(title); len(r) > 200 {
		title = string(r[:200])
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Source: <%s>  \nClipped: %s\n", u.String(), s.now().Format("2006-01-02 15:04"))
	if note := strings.TrimSpace(in.Note); note != "" {
		b.WriteString("\n" + note + "\n")
	}
	if sel := strings.TrimSpace(in.Selection); sel != "" {
		if len(sel) > 50_000 {
			sel = sel[:50_000]
		}
		b.WriteString("\n")
		for _, line := range strings.Split(sel, "\n") {
			b.WriteString("> " + line + "\n")
		}
	}
	inbox, err := s.spaceOfKind(ctx, "inbox")
	if err != nil {
		return Page{}, err
	}
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		id, err = s.insertPage(ctx, tx, inbox, nil, title, b.String(), nil, u.String())
		return err
	})
	if err != nil {
		return Page{}, err
	}
	return s.Page(ctx, id)
}

// FromTicket drafts a KB article from a resolved ticket and links the two.
func (s *Service) FromTicket(ctx context.Context, ticketID, spaceID int64) (Page, error) {
	b, err := s.Tickets.TicketBrief(ctx, ticketID)
	if err != nil {
		if errors.Is(err, entity.ErrNotFound) {
			return Page{}, pgx.ErrNoRows
		}
		return Page{}, err
	}
	title, err := cleanTitle(strings.NewReplacer("[", "(", "]", ")", "|", "-").Replace(b.Subject))
	if err != nil {
		title = fmt.Sprintf("Ticket %d", ticketID)
	}
	quote := func(s string) string {
		s = strings.TrimSpace(s)
		if s == "" {
			return "_(none)_\n"
		}
		var q strings.Builder
		for _, line := range strings.Split(s, "\n") {
			q.WriteString("> " + line + "\n")
		}
		return q.String()
	}
	body := fmt.Sprintf(`# %s

Source: [[ticket:%d]] (%s)

## Problem
%s
## Cause

## Solution
%s
## Applies to
`, title, ticketID, b.RequesterEmail, quote(b.FirstText), quote(b.LastReply))
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		if id, err = s.insertPage(ctx, tx, spaceID, nil, title, body, nil, ""); err != nil {
			return err
		}
		if err := links.Add(ctx, tx, "ticket", ticketID, "page", id, "article"); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "article_created", map[string]any{"page_id": id})
	})
	if err != nil {
		return Page{}, err
	}
	return s.Page(ctx, id)
}
