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
	pw, err := s.password(m)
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

// SyncMailbox imports new INBOX messages. On the very first run it pulls only
// the last ImportDays of history. Progress (last UID) is saved after every
// message, so a crash never re-imports or skips mail.
func (s *Service) SyncMailbox(ctx context.Context, m *Mailbox) (imported int, err error) {
	defer func() {
		msg := ""
		if err != nil {
			msg = err.Error()
		}
		_, _ = s.DB.Exec(context.WithoutCancel(ctx), `UPDATE mailboxes SET last_sync_at=$2, last_error=$3 WHERE id=$1`, m.ID, s.now(), msg)
	}()

	pw, err := s.password(m)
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
		return 0, fmt.Errorf("select INBOX: %w", err)
	}
	lastUID := m.LastUID
	if int64(sel.UIDValidity) != m.UIDValidity {
		// Mailbox was rebuilt server-side: UIDs mean nothing now. Re-scan;
		// Message-ID dedupe stops duplicates.
		lastUID = 0
		if _, err := s.DB.Exec(ctx, `UPDATE mailboxes SET uidvalidity=$2, last_uid=0 WHERE id=$1`, m.ID, int64(sel.UIDValidity)); err != nil {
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
				slog.Warn("skipping oversized message", "mailbox", m.Email, "uid", uid, "size", msg.RFC822Size)
			case raw == nil:
				slog.Warn("message without body", "mailbox", m.Email, "uid", uid)
			default:
				res, err := s.Ingest(ctx, m, uid, raw)
				if err != nil {
					// A message that cannot be parsed or stored must not block the queue forever.
					slog.Error("ingest failed", "mailbox", m.Email, "uid", uid, "err", err)
				} else if !res.Duplicate {
					imported++
				}
			}
			if _, err := s.DB.Exec(ctx, `UPDATE mailboxes SET last_uid=$2 WHERE id=$1 AND last_uid < $2`, m.ID, uid); err != nil {
				return imported, err
			}
			m.LastUID = uid
		}
	}
	_ = c.Logout().Wait()
	return imported, nil
}

// Runner polls every enabled mailbox on an interval and wakes snoozed tickets.
type Runner struct {
	Svc      *Service
	Interval time.Duration
	trigger  chan int64
}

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
