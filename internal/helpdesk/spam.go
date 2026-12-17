package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	netmail "net/mail"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Spam handling on top of Gmail's own filter (which keeps most of it out of
// the inbox): blocked senders, a banner on spam tickets to block or release
// them, and spam moved to Trash on its own after a while.

type BlockedSender struct {
	ID        int64      `json:"id"`
	Pattern   string     `json:"pattern"`
	Domain    bool       `json:"domain"` // a whole domain, not one address
	Note      string     `json:"note"`
	CreatedBy string     `json:"created_by"`
	CreatedAt time.Time  `json:"created_at"`
	Hits      int        `json:"hits"`
	LastHitAt *time.Time `json:"last_hit_at"`
}

// freeMailDomains are shared by everyone; blocking one would block strangers.
var freeMailDomains = map[string]bool{
	"gmail.com": true, "googlemail.com": true, "outlook.com": true, "hotmail.com": true, "live.com": true, "msn.com": true,
	"yahoo.com": true, "yahoo.co.in": true, "ymail.com": true, "icloud.com": true, "me.com": true, "mac.com": true, "aol.com": true,
	"proton.me": true, "protonmail.com": true, "zoho.com": true, "zohomail.in": true, "yandex.com": true, "gmx.com": true, "gmx.de": true,
	"mail.com": true, "rediffmail.com": true, "hey.com": true, "fastmail.com": true, "tutanota.com": true, "qq.com": true, "163.com": true,
}

var domainRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

// normaliseBlock turns "Ravi <RAVI@Spam.io>", "@spam.io" or "*.spam.io"
// into the pattern stored.
func normaliseBlock(raw string) (pattern string, domain bool, err error) {
	raw = strings.ToLower(strings.TrimSpace(raw))
	if strings.Contains(raw, "<") {
		if a, err := netmail.ParseAddress(raw); err == nil {
			raw = a.Address
		}
	}
	raw = strings.TrimPrefix(strings.TrimPrefix(raw, "*."), "@")
	if raw == "" {
		return "", false, badRequest("Type an address (name@example.com) or a domain (example.com).")
	}
	if strings.Contains(raw, "@") {
		a, err := netmail.ParseAddress(raw)
		if err != nil || a.Address != raw || !domainRe.MatchString(raw[strings.LastIndex(raw, "@")+1:]) {
			return "", false, badRequest(fmt.Sprintf("%q is not an email address.", raw))
		}
		return raw, false, nil
	}
	if !domainRe.MatchString(raw) || len(raw) > 253 {
		return "", false, badRequest(fmt.Sprintf("%q is not an address or a domain.", raw))
	}
	return raw, true, nil
}

func domainOf(email string) string {
	if i := strings.LastIndex(email, "@"); i >= 0 {
		return strings.ToLower(email[i+1:])
	}
	return ""
}

// coversDomain: the domain pattern d covers host (itself or a subdomain).
func coversDomain(d, host string) bool { return host == d || strings.HasSuffix(host, "."+d) }

const blockedCols = `b.id, b.pattern, position('@' in b.pattern) = 0, b.note, coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = b.created_by), ''),
	b.created_at, b.hits, b.last_hit_at`

func scanBlocked(row pgx.Row) (BlockedSender, error) {
	var b BlockedSender
	err := row.Scan(&b.ID, &b.Pattern, &b.Domain, &b.Note, &b.CreatedBy, &b.CreatedAt, &b.Hits, &b.LastHitAt)
	return b, err
}

func (s *Service) BlockedSenders(ctx context.Context, q string) ([]BlockedSender, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+blockedCols+` FROM blocked_senders b
		WHERE $1 = '' OR b.pattern ILIKE '%' || $1 || '%' OR b.note ILIKE '%' || $1 || '%' ORDER BY b.created_at DESC, b.id DESC LIMIT 1000`, strings.TrimSpace(q))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []BlockedSender{}
	for rows.Next() {
		b, err := scanBlocked(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// Block adds an address or a domain. Our own addresses and shared mail
// services (gmail.com and the like) are refused.
func (s *Service) Block(ctx context.Context, raw, note string) (*BlockedSender, error) {
	pattern, domain, err := normaliseBlock(raw)
	if err != nil {
		return nil, err
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > 200 {
		return nil, badRequest("The note is too long (200 characters at most).")
	}
	if domain && freeMailDomains[pattern] {
		return nil, badRequest(fmt.Sprintf("Blocking %s would block everyone who uses it. Block the address instead.", pattern))
	}
	mbs, err := s.Mailboxes(access.With(ctx, nil))
	if err != nil {
		return nil, err
	}
	for _, m := range mbs {
		own := append([]string{m.Email}, func() (l []string) {
			for _, a := range m.Aliases {
				l = append(l, a.Email)
			}
			return
		}()...)
		for _, e := range own {
			if (!domain && strings.EqualFold(e, pattern)) || (domain && coversDomain(pattern, domainOf(e))) {
				return nil, badRequest(fmt.Sprintf("%s is one of your own mailboxes; blocking it would stop your own mail.", e))
			}
		}
	}
	var id int64
	err = s.DB.QueryRow(ctx, `INSERT INTO blocked_senders (pattern, note, created_by) VALUES ($1, $2, nullif($3::bigint, 0)) RETURNING id`,
		pattern, note, access.User(ctx)).Scan(&id)
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return nil, httpx.NewError(http.StatusConflict, "conflict", fmt.Sprintf("%s is already blocked.", pattern))
	}
	if err != nil {
		return nil, err
	}
	_ = activity.Record(ctx, s.DB, "settings", 0, "sender_blocked", map[string]any{"pattern": pattern})
	b, err := scanBlocked(s.DB.QueryRow(ctx, `SELECT `+blockedCols+` FROM blocked_senders b WHERE b.id=$1`, id))
	return &b, err
}

func (s *Service) Unblock(ctx context.Context, id int64) error {
	var pattern string
	if err := s.DB.QueryRow(ctx, `DELETE FROM blocked_senders WHERE id=$1 RETURNING pattern`, id).Scan(&pattern); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.ErrNotFound
		}
		return err
	}
	_ = activity.Record(ctx, s.DB, "settings", 0, "sender_unblocked", map[string]any{"pattern": pattern})
	return nil
}

// blockFor finds the entry blocking an address: the address itself first,
// then its domain or a parent domain.
func blockFor(ctx context.Context, q rowQuerier, email string) (*BlockedSender, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	host := domainOf(email)
	if host == "" {
		return nil, nil
	}
	b, err := scanBlocked(q.QueryRow(ctx, `SELECT `+blockedCols+` FROM blocked_senders b
		WHERE lower(b.pattern) = $1 OR lower(b.pattern) = $2 OR $2 LIKE '%.' || lower(b.pattern)
		ORDER BY position('@' in b.pattern) DESC, length(b.pattern) DESC LIMIT 1`, email, host))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &b, nil
}

// SenderCheck: what the spam banner offers for one sender.
type SenderCheck struct {
	Email  string         `json:"email"`
	Domain string         `json:"domain"`
	Free   bool           `json:"free"` // a shared mail service: only the address can be blocked
	Own    bool           `json:"own"`  // one of our mailboxes
	Block  *BlockedSender `json:"block"`
}

func (s *Service) CheckSender(ctx context.Context, email string) (*SenderCheck, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	c := &SenderCheck{Email: email, Domain: domainOf(email)}
	c.Free = freeMailDomains[c.Domain]
	mbs, err := s.Mailboxes(access.With(ctx, nil))
	if err != nil {
		return nil, err
	}
	for _, m := range mbs {
		if m.owns(email) || coversDomain(c.Domain, domainOf(m.Email)) || coversDomain(domainOf(m.Email), c.Domain) {
			c.Own = true
		}
	}
	if c.Block, err = blockFor(ctx, s.DB, email); err != nil {
		return nil, err
	}
	return c, nil
}

// ---- spam to Trash ----

const spamDueSQL = `status = 'spam' AND deleted_at IS NULL AND coalesce(status_changed_at, updated_at) < $2::timestamptz - make_interval(days => $1)`

// SpamDue counts the spam a delay of days would move to Trash now.
func (s *Service) SpamDue(ctx context.Context, days int) (int, error) {
	if days <= 0 {
		return 0, nil
	}
	var n int
	err := s.DB.QueryRow(ctx, `SELECT count(*) FROM tickets WHERE `+spamDueSQL+` AND ($3::bigint[] IS NULL OR project_id = ANY($3))`, days, s.now(), scopeArg(ctx)).Scan(&n)
	return n, err
}

// AutoTrashSpam moves spam older than the workspace setting to Trash, from
// where it is deleted for good like anything else there.
func (s *Service) AutoTrashSpam(ctx context.Context) (int, error) {
	if s.Settings == nil {
		return 0, nil
	}
	days := s.Settings.SpamDeleteAfter(ctx)
	if days <= 0 {
		return 0, nil
	}
	total := 0
	for {
		var n int
		err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `UPDATE tickets SET deleted_at = $2, deleted_by = NULL WHERE id IN (
				SELECT id FROM tickets WHERE `+spamDueSQL+` ORDER BY id LIMIT `+strconv.Itoa(archiveBatch)+` FOR UPDATE SKIP LOCKED) RETURNING id`, days, s.now())
			if err != nil {
				return err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
			if err != nil {
				return err
			}
			for _, id := range ids {
				if err := activity.Record(ctx, tx, "ticket", id, "trashed", map[string]any{"auto": true, "spam_days": days}); err != nil {
					return err
				}
			}
			n = len(ids)
			return nil
		})
		total += n
		if err != nil || n < archiveBatch {
			return total, err
		}
	}
}

// ---- HTTP ----

func (h *Handler) listBlocked(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.BlockedSenders(r.Context(), r.URL.Query().Get("q"))
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) addBlocked(w http.ResponseWriter, r *http.Request) {
	var in struct{ Pattern, Note string }
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	b, err := h.Svc.Block(r.Context(), in.Pattern, in.Note)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, b)
}

func (h *Handler) removeBlocked(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err == nil {
		err = h.Svc.Unblock(r.Context(), id)
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) checkSender(w http.ResponseWriter, r *http.Request) {
	c, err := h.Svc.CheckSender(r.Context(), r.URL.Query().Get("email"))
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, c)
}

func (h *Handler) spamDue(w http.ResponseWriter, r *http.Request) {
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	n, err := h.Svc.SpamDue(r.Context(), days)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"count": n})
}
