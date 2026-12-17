package helpdesk

import (
	"bufio"
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/textproto"
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/jackc/pgx/v5"
)

// Gmail sorts mail into tabs (Primary, Promotions, Social, Updates, Forums).
// IMAP does not expose the tab as a label, but Gmail's X-GM-RAW search
// accepts "category:…". go-imap has no X-GM-RAW, so this speaks just enough
// IMAP on its own short-lived connection: LOGIN, EXAMINE, four searches.

var gmailCategories = []string{"promotions", "social", "updates", "forums"}

// CategoryFunc maps INBOX UIDs (>= fromUID) to a Gmail category; UIDs not in
// the map are Primary. newerDays > 0 limits the search like the first import.
type CategoryFunc func(ctx context.Context, m *Mailbox, password string, fromUID int64, newerDays int) (map[int64]string, error)

func isGmail(m *Mailbox) bool { return strings.EqualFold(m.IMAPHost, "imap.gmail.com") }

func (s *Service) categorizer() CategoryFunc {
	if s.Categories != nil {
		return s.Categories
	}
	if s.IMAP != nil { // tests with a fake IMAP server: no Gmail tabs
		return nil
	}
	return func(ctx context.Context, m *Mailbox, pw string, from int64, days int) (map[int64]string, error) {
		if !isGmail(m) {
			return nil, nil
		}
		d := tls.Dialer{NetDialer: &net.Dialer{Timeout: 15 * time.Second}, Config: &tls.Config{ServerName: m.IMAPHost, MinVersion: tls.VersionTLS12}}
		conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(m.IMAPHost, strconv.Itoa(m.IMAPPort)))
		if err != nil {
			return nil, err
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(60 * time.Second))
		return gmailCategorySearch(conn, m.Username, pw, from, days)
	}
}

func imapQuote(s string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"`
}

// gmailCategorySearch runs the session over an established connection.
func gmailCategorySearch(conn net.Conn, user, pw string, fromUID int64, newerDays int) (map[int64]string, error) {
	r := bufio.NewReader(conn)
	line, err := r.ReadString('\n')
	if err != nil || !strings.HasPrefix(line, "* OK") {
		return nil, fmt.Errorf("imap greeting: %q %v", strings.TrimSpace(line), err)
	}
	n := 0
	cmd := func(c string) ([]string, error) {
		n++
		tag := "g" + strconv.Itoa(n)
		if _, err := fmt.Fprintf(conn, "%s %s\r\n", tag, c); err != nil {
			return nil, err
		}
		var untagged []string
		for {
			l, err := r.ReadString('\n')
			if err != nil {
				return nil, err
			}
			l = strings.TrimRight(l, "\r\n")
			if strings.HasPrefix(l, tag+" ") {
				if !strings.HasPrefix(l, tag+" OK") {
					return nil, fmt.Errorf("imap %s: %s", strings.Fields(c)[0], strings.TrimPrefix(l, tag+" "))
				}
				return untagged, nil
			}
			untagged = append(untagged, l)
		}
	}
	if _, err := cmd("LOGIN " + imapQuote(user) + " " + imapQuote(pw)); err != nil {
		return nil, err
	}
	if _, err := cmd("EXAMINE INBOX"); err != nil {
		return nil, err
	}
	if fromUID < 1 {
		fromUID = 1
	}
	out := map[int64]string{}
	for _, cat := range gmailCategories {
		q := "category:" + cat
		if newerDays > 0 {
			q += fmt.Sprintf(" newer_than:%dd", newerDays)
		}
		lines, err := cmd(fmt.Sprintf("UID SEARCH UID %d:* X-GM-RAW %s", fromUID, imapQuote(q)))
		if err != nil {
			return nil, err
		}
		for _, l := range lines {
			if !strings.HasPrefix(l, "* SEARCH") {
				continue
			}
			for _, f := range strings.Fields(strings.TrimPrefix(l, "* SEARCH")) {
				if uid, err := strconv.ParseInt(f, 10, 64); err == nil && uid >= fromUID {
					out[uid] = cat
				}
			}
		}
	}
	_, _ = cmd("LOGOUT")
	return out, nil
}

// Backfill fills in Gmail tabs and unsubscribe headers for mail imported
// before workdesk read them. Only INBOX (inbound) messages are touched.
func (s *Service) Backfill(ctx context.Context, m *Mailbox) (categorised, unsub int, err error) {
	pw, err := s.password(ctx, m)
	if err != nil {
		return 0, 0, err
	}
	if cf := s.categorizer(); cf != nil {
		cats, err := cf(ctx, m, pw, 1, 0)
		if err != nil {
			return 0, 0, fmt.Errorf("gmail categories: %w", err)
		}
		byCat := map[string][]int64{}
		for uid, c := range cats {
			byCat[c] = append(byCat[c], uid)
		}
		for c, uids := range byCat {
			tag, err := s.DB.Exec(ctx, `UPDATE messages SET gmail_category=$3 WHERE mailbox_id=$1 AND direction='in' AND imap_uid = ANY($2)`, m.ID, uids, c)
			if err != nil {
				return 0, 0, err
			}
			categorised += int(tag.RowsAffected())
		}
		if _, err := s.DB.Exec(ctx, `UPDATE tickets t SET category = f.gmail_category, automated = t.automated OR f.gmail_category <> ''
			FROM (SELECT DISTINCT ON (ticket_id) ticket_id, gmail_category FROM messages
			      WHERE mailbox_id=$1 AND direction='in' ORDER BY ticket_id, sent_at, id) f
			WHERE t.id = f.ticket_id AND t.mailbox_id=$1`, m.ID); err != nil {
			return categorised, 0, err
		}
	}

	rows, err := s.DB.Query(ctx, `SELECT imap_uid FROM messages WHERE mailbox_id=$1 AND direction='in' AND imap_uid IS NOT NULL AND list_unsubscribe = ''`, m.ID)
	if err != nil {
		return categorised, 0, err
	}
	uids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil || len(uids) == 0 {
		return categorised, 0, err
	}
	c, err := s.dialer()(ctx, m, pw)
	if err != nil {
		return categorised, 0, err
	}
	defer c.Close()
	if _, err := c.Select("INBOX", &imap.SelectOptions{ReadOnly: true}).Wait(); err != nil {
		return categorised, 0, err
	}
	hdr := &imap.FetchItemBodySection{Specifier: imap.PartSpecifierHeader, HeaderFields: []string{"List-Unsubscribe", "List-Unsubscribe-Post"}, Peek: true}
	for start := 0; start < len(uids); start += 200 {
		batch := uids[start:min(start+200, len(uids))]
		set := make([]imap.UID, len(batch))
		for i, u := range batch {
			set[i] = imap.UID(u)
		}
		msgs, err := c.Fetch(imap.UIDSetNum(set...), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{hdr}}).Collect()
		if err != nil {
			return categorised, unsub, err
		}
		for _, msg := range msgs {
			raw := msg.FindBodySection(hdr)
			if len(raw) == 0 {
				continue
			}
			h, err := textproto.NewReader(bufio.NewReader(strings.NewReader(string(raw) + "\r\n"))).ReadMIMEHeader()
			if err != nil && len(h) == 0 {
				continue
			}
			lu := strings.TrimSpace(h.Get("List-Unsubscribe"))
			if lu == "" || len(lu) > 2000 {
				continue
			}
			post := strings.Contains(strings.ToLower(h.Get("List-Unsubscribe-Post")), "list-unsubscribe=one-click")
			if _, err := s.DB.Exec(ctx, `UPDATE messages SET list_unsubscribe=$3, list_unsubscribe_post=$4 WHERE mailbox_id=$1 AND direction='in' AND imap_uid=$2`,
				m.ID, int64(msg.UID), lu, post); err != nil {
				return categorised, unsub, err
			}
			unsub++
		}
	}
	_ = c.Logout().Wait()
	return categorised, unsub, nil
}
