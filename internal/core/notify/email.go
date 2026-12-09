package notify

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Mailer sends one plain-text email from the workspace's primary mailbox.
type Mailer interface {
	SendSystem(ctx context.Context, to, subject, body string) error
}

// Emailer sends the email copy of notifications in the background, so the
// action that caused one (assigning a ticket) never waits on SMTP. Failed
// sends are retried a few times on later passes.
type Emailer struct {
	DB        *pgxpool.Pool
	Mail      Mailer
	PublicURL string
	OrgName   func(context.Context) string
	Interval  time.Duration
}

const maxAttempts = 5

func (e *Emailer) Run(ctx context.Context) {
	iv := e.Interval
	if iv <= 0 {
		iv = 30 * time.Second
	}
	t := time.NewTicker(iv)
	defer t.Stop()
	for {
		if n, err := e.Deliver(ctx); err != nil {
			slog.Warn("notification emails failed", "err", err)
		} else if n > 0 {
			slog.Info("notification emails sent", "count", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

type pending struct {
	id                       int64
	email, name, title, body string
	href, actor              string
	wants                    bool
}

// Deliver sends what is waiting and returns how many went out.
func (e *Emailer) Deliver(ctx context.Context) (int, error) {
	rows, err := e.DB.Query(ctx, `SELECT n.id, u.email, u.name, n.title, n.body, n.href,
		coalesce(nullif(a.name, ''), a.email, ''), u.notify_email AND u.status = 'active'
		FROM notifications n JOIN users u ON u.id = n.user_id LEFT JOIN users a ON a.id = n.actor_id
		WHERE n.email_state = '' ORDER BY n.id LIMIT 50`)
	if err != nil {
		return 0, err
	}
	var batch []pending
	for rows.Next() {
		var p pending
		if err := rows.Scan(&p.id, &p.email, &p.name, &p.title, &p.body, &p.href, &p.actor, &p.wants); err != nil {
			rows.Close()
			return 0, err
		}
		batch = append(batch, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	sent := 0
	for _, p := range batch {
		if !p.wants || e.Mail == nil {
			if _, err := e.DB.Exec(ctx, `UPDATE notifications SET email_state='skipped' WHERE id=$1`, p.id); err != nil {
				return sent, err
			}
			continue
		}
		subject, body := e.compose(ctx, p)
		if err := e.Mail.SendSystem(ctx, p.email, subject, body); err != nil {
			msg := err.Error()
			if len(msg) > 300 {
				msg = msg[:300]
			}
			if _, err := e.DB.Exec(ctx, `UPDATE notifications SET email_attempts = email_attempts + 1, email_error=$2,
				email_state = CASE WHEN email_attempts + 1 >= $3 THEN 'failed' ELSE '' END WHERE id=$1`, p.id, msg, maxAttempts); err != nil {
				return sent, err
			}
			continue
		}
		if _, err := e.DB.Exec(ctx, `UPDATE notifications SET email_state='sent', email_attempts = email_attempts + 1, email_error='' WHERE id=$1`, p.id); err != nil {
			return sent, err
		}
		sent++
	}
	return sent, nil
}

func (e *Emailer) compose(ctx context.Context, p pending) (string, string) {
	org := "workdesk"
	if e.OrgName != nil {
		if n := strings.TrimSpace(e.OrgName(ctx)); n != "" {
			org = n
		}
	}
	name := p.name
	if name == "" {
		name = "there"
	}
	by := ""
	if p.actor != "" {
		by = " by " + p.actor
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Hi %s,\n\n%s%s:\n\n  %s\n\n", name, strings.TrimSuffix(p.body, "."), by, p.title)
	if p.href != "" {
		fmt.Fprintf(&b, "Open it: %s%s\n\n", e.PublicURL, p.href)
	}
	fmt.Fprintf(&b, "You get this email because email notifications are on for your account. Turn them off in %s/settings/profile.\n\n— %s", e.PublicURL, org)
	return "[" + org + "] " + p.title, b.String()
}
