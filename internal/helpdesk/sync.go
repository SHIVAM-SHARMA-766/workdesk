package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"slices"
	"strconv"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
)

// IMAPDialer opens an authenticated IMAP connection for a mailbox.
type IMAPDialer func(ctx context.Context, m *Mailbox, password string) (*imapclient.Client, error)

func DefaultIMAPDialer(_ context.Context, m *Mailbox, password string) (*imapclient.Client, error) {
	addr := net.JoinHostPort(m.IMAPHost, strconv.Itoa(m.IMAPPort))
	c, err := imapclient.DialTLS(addr, &imapclient.Options{Dialer: &net.Dialer{Timeout: 20 * time.Second}})
	if err != nil {
		return nil, fmt.Errorf("connect %s: %w", addr, err)
	}
	if m.oauth() {
		if err := c.Authenticate(xoauth2(m.Username, password)); err != nil {
			c.Close()
			return nil, fmt.Errorf("login failed (sign in with %s again): %w", oauthLabel[m.AuthMethod], err)
		}
		return c, nil
	}
	if err := c.Login(m.Username, password).Wait(); err != nil {
		c.Close()
		return nil, fmt.Errorf("login failed (check the app password): %w", err)
	}
	return c, nil
}

const fetchBatch = 20

var fullBody = &imap.FetchItemBodySection{Peek: true} // BODY.PEEK[]: does not mark mail as read in Gmail

// TestConnection logs in and selects INBOX without importing anything.
func (s *Service) TestConnection(ctx context.Context, m *Mailbox) (uint32, error) {
	pw, err := s.password(ctx, m)
	if err != nil {
		return 0, err
	}
	c, err := s.dialer()(ctx, m, pw)
	if err != nil {
		return 0, err
	}
	defer c.Close()
	sel, err := c.Select("INBOX", &imap.SelectOptions{ReadOnly: true}).Wait()
	if err != nil {
		return 0, err
	}
	_ = c.Logout().Wait()
	return sel.NumMessages, nil
}

func (s *Service) dialer() IMAPDialer {
	if s.IMAP != nil {
		return s.IMAP
	}
	return DefaultIMAPDialer
}

// folder describes one IMAP folder we track and where its checkpoint lives.
type folder struct {
	name        string
	uidValidity int64
	lastUID     int64
	colValidity string // mailboxes column names (constants, never user input)
	colLast     string
	// onlyExisting: Sent mail is only attached to tickets that already exist,
	// so every email ever sent does not become a ticket.
	onlyExisting bool
	// categories: Gmail tab per UID (INBOX only).
	categories map[int64]string
}

// SyncMailbox imports new INBOX messages, then new Sent messages that belong to
// existing tickets. On the very first run it pulls only the last ImportDays.
// Progress (last UID) is saved after every message, so a crash never
// re-imports or skips mail.
func (s *Service) SyncMailbox(ctx context.Context, m *Mailbox) (imported int, err error) {
	defer func() {
		msg := ""
		if err != nil {
			msg = err.Error()
		}
		_, _ = s.DB.Exec(context.WithoutCancel(ctx), `UPDATE mailboxes SET last_sync_at=$2, last_error=$3 WHERE id=$1`, m.ID, s.now(), msg)
	}()

	pw, err := s.password(ctx, m)
	if err != nil {
		return 0, err
	}
	c, err := s.dialer()(ctx, m, pw)
	if err != nil {
		return 0, err
	}
	defer c.Close()

	// Gmail tabs for the mail about to be imported, so rules can use them.
	var cats map[int64]string
	if cf := s.categorizer(); cf != nil {
		from, days := m.LastUID+1, 0
		if m.LastUID == 0 {
			from, days = 1, m.ImportDays
		}
		if cats, err = cf(ctx, m, pw, from, days); err != nil {
			slog.Warn("gmail categories unavailable; importing without them", "mailbox", m.Email, "err", err)
			cats, err = nil, nil
		}
	}
	n, err := s.syncFolder(ctx, c, m, folder{name: "INBOX", uidValidity: m.UIDValidity, lastUID: m.LastUID,
		colValidity: "uidvalidity", colLast: "last_uid", categories: cats})
	imported += n
	if err != nil {
		return imported, err
	}

	sent := m.SentFolder
	if sent == "" {
		if sent, err = findSentFolder(c); err != nil {
			return imported, err
		}
		if sent != "" {
			if _, err := s.DB.Exec(ctx, `UPDATE mailboxes SET sent_folder=$2 WHERE id=$1`, m.ID, sent); err != nil {
				return imported, err
			}
			m.SentFolder = sent
		}
	}
	if sent != "" {
		n, err = s.syncFolder(ctx, c, m, folder{name: sent, uidValidity: m.SentUIDValidity, lastUID: m.SentLastUID,
			colValidity: "sent_uidvalidity", colLast: "sent_last_uid", onlyExisting: true})
		imported += n
		if err != nil {
			return imported, fmt.Errorf("sent folder: %w", err)
		}
	}
	_ = c.Logout().Wait()
	return imported, nil
}

// findSentFolder prefers the \Sent special-use attribute (Gmail: "[Gmail]/Sent Mail",
// localised names differ), falling back to common names.
func findSentFolder(c *imapclient.Client) (string, error) {
	boxes, err := c.List("", "*", nil).Collect()
	if err != nil {
		return "", fmt.Errorf("list folders: %w", err)
	}
	fallback := ""
	for _, b := range boxes {
		for _, a := range b.Attrs {
			if a == imap.MailboxAttrSent {
				return b.Mailbox, nil
			}
		}
		switch b.Mailbox {
		case "[Gmail]/Sent Mail", "Sent", "Sent Items", "Sent Messages":
			fallback = b.Mailbox
		}
	}
	return fallback, nil
}

func (s *Service) syncFolder(ctx context.Context, c *imapclient.Client, m *Mailbox, f folder) (imported int, err error) {
	sel, err := c.Select(f.name, &imap.SelectOptions{ReadOnly: true}).Wait()
	if err != nil {
		return 0, fmt.Errorf("select %s: %w", f.name, err)
	}
	lastUID := f.lastUID
	if int64(sel.UIDValidity) != f.uidValidity {
		// Folder was rebuilt server-side: UIDs mean nothing now. Re-scan;
		// Message-ID dedupe stops duplicates.
		lastUID = 0
		if _, err := s.DB.Exec(ctx, `UPDATE mailboxes SET `+f.colValidity+`=$2, `+f.colLast+`=0 WHERE id=$1`, m.ID, int64(sel.UIDValidity)); err != nil {
			return 0, err
		}
	}

	crit := &imap.SearchCriteria{}
	if lastUID == 0 {
		crit.Since = s.now().AddDate(0, 0, -m.ImportDays)
	} else {
		crit.UID = []imap.UIDSet{{imap.UIDRange{Start: imap.UID(lastUID + 1), Stop: 0}}}
	}
	found, err := c.UIDSearch(crit, nil).Wait()
	if err != nil {
		return 0, fmt.Errorf("search: %w", err)
	}
	var uids []imap.UID
	for _, u := range found.AllUIDs() {
		if int64(u) > lastUID { // "N:*" always returns the newest message, even if old
			uids = append(uids, u)
		}
	}
	slices.Sort(uids)

	for start := 0; start < len(uids); start += fetchBatch {
		if ctx.Err() != nil {
			return imported, ctx.Err()
		}
		batch := uids[start:min(start+fetchBatch, len(uids))]
		msgs, err := c.Fetch(imap.UIDSetNum(batch...), &imap.FetchOptions{
			UID: true, RFC822Size: true, BodySection: []*imap.FetchItemBodySection{fullBody},
		}).Collect()
		if err != nil {
			return imported, fmt.Errorf("fetch: %w", err)
		}
		slices.SortFunc(msgs, func(a, b *imapclient.FetchMessageBuffer) int { return int(a.UID) - int(b.UID) })
		for _, msg := range msgs {
			uid := int64(msg.UID)
			raw := msg.FindBodySection(fullBody)
			switch {
			case msg.RFC822Size > maxPartSize*2:
				slog.Warn("skipping oversized message", "mailbox", m.Email, "folder", f.name, "uid", uid, "size", msg.RFC822Size)
			case raw == nil:
				slog.Warn("message without body", "mailbox", m.Email, "folder", f.name, "uid", uid)
			default:
				res, err := s.Ingest(ctx, m, uid, raw, IngestOptions{OnlyExisting: f.onlyExisting, Category: f.categories[uid]})
				if err != nil {
					// A message that cannot be parsed or stored must not block the queue forever.
					slog.Error("ingest failed", "mailbox", m.Email, "folder", f.name, "uid", uid, "err", err)
				} else if !res.Duplicate && !res.Skipped {
					imported++
				}
			}
			if _, err := s.DB.Exec(ctx, `UPDATE mailboxes SET `+f.colLast+`=$2 WHERE id=$1 AND `+f.colLast+` < $2`, m.ID, uid); err != nil {
				return imported, err
			}
		}
	}
	return imported, nil
}

// Runner polls every enabled mailbox on an interval and wakes snoozed tickets.
type Runner struct {
	Svc      *Service
	Interval time.Duration
	trigger  chan int64
	lastTime time.Time // last pass of the scheduled rules
}

// timeRulesEvery spaces out the scheduled-rule passes (they read every open ticket).
const timeRulesEvery = 5 * time.Minute

func NewRunner(svc *Service, interval time.Duration) *Runner {
	return &Runner{Svc: svc, Interval: interval, trigger: make(chan int64, 8)}
}

// Trigger asks for an immediate sync of one mailbox (0 = all). Never blocks.
func (r *Runner) Trigger(id int64) {
	select {
	case r.trigger <- id:
	default:
	}
}

func (r *Runner) Run(ctx context.Context) {
	t := time.NewTicker(r.Interval)
	defer t.Stop()
	r.tick(ctx, 0)
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r.tick(ctx, 0)
		case id := <-r.trigger:
			r.tick(ctx, id)
		}
	}
}

func (r *Runner) tick(ctx context.Context, only int64) {
	if n, err := r.Svc.WakeSnoozed(ctx); err != nil {
		slog.Warn("wake snoozed failed", "err", err)
	} else if n > 0 {
		slog.Info("snoozed tickets reopened", "count", n)
	}
	if err := r.Svc.PurgeUploads(ctx); err != nil {
		slog.Warn("purge uploads failed", "err", err)
	}
	if n, err := r.Svc.SendNotices(ctx); err != nil {
		slog.Warn("customer notices failed", "err", err)
	} else if n > 0 {
		slog.Info("customer notices sent", "count", n)
	}
	if n, err := r.Svc.SLAAlerts(ctx); err != nil {
		slog.Warn("sla alerts failed", "err", err)
	} else if n > 0 {
		slog.Info("sla notifications sent", "count", n)
	}
	if n, err := r.Svc.DueAlerts(ctx); err != nil {
		slog.Warn("due date alerts failed", "err", err)
	} else if n > 0 {
		slog.Info("due date notifications sent", "count", n)
	}
	if n, err := r.Svc.AutoResolve(ctx); err != nil {
		slog.Warn("auto-resolve failed", "err", err)
	} else if n > 0 {
		slog.Info("tickets auto-resolved", "count", n)
	}
	if time.Since(r.lastTime) >= timeRulesEvery {
		r.lastTime = time.Now()
		if n, err := r.Svc.RunTimeRules(ctx); err != nil {
			slog.Warn("scheduled rules failed", "err", err)
		} else if n > 0 {
			slog.Info("scheduled rules acted", "count", n)
		}
	}
	if n, err := r.Svc.PurgeExpired(ctx); err != nil {
		slog.Warn("emptying trash failed", "err", err)
	} else if n > 0 {
		slog.Info("tickets deleted from trash", "count", n)
	}
	if n, err := r.Svc.AutoTrashSpam(ctx); err != nil {
		slog.Warn("moving old spam to trash failed", "err", err)
	} else if n > 0 {
		slog.Info("old spam moved to trash", "count", n)
	}
	if n, err := r.Svc.AutoArchive(ctx); err != nil {
		slog.Warn("auto-archive failed", "err", err)
	} else if n > 0 {
		slog.Info("tickets archived", "count", n)
	}
	if n, err := r.Svc.DueFollowUps(ctx); err != nil {
		slog.Warn("follow-ups failed", "err", err)
	} else if n > 0 {
		slog.Info("follow-ups due", "count", n)
	}
	mbs, err := r.Svc.Mailboxes(ctx)
	if err != nil {
		slog.Error("list mailboxes", "err", err)
		return
	}
	// Sequential on purpose: four mailboxes, tiny VM.
	for _, m := range mbs {
		if !m.Enabled || (only != 0 && m.ID != only) {
			continue
		}
		sctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		n, err := r.Svc.SyncMailbox(sctx, m)
		cancel()
		switch {
		case err != nil && !errors.Is(err, context.Canceled):
			slog.Warn("mailbox sync failed", "mailbox", m.Email, "err", err)
		case n > 0:
			slog.Info("mailbox synced", "mailbox", m.Email, "imported", n)
		}
	}
}
