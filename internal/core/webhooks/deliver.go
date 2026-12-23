package webhooks

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

const (
	sendTimeout  = 10 * time.Second
	claimLease   = 2 * time.Minute
	claimBatch   = 20
	responseKeep = 1024
)

var errBlockedAddr = errors.New("address not allowed: private, local or link-local network")

// cgnat is shared address space (carrier NAT), also not the public internet.
var cgnat = netip.MustParsePrefix("100.64.0.0/10")

// blocked reports whether a webhook may not connect to ip. Link-local
// (cloud metadata lives there), unspecified and multicast are always
// refused; private and loopback only when AllowPrivate is off.
func blocked(ip netip.Addr, allowPrivate bool) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() {
		return true
	}
	if allowPrivate {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || cgnat.Contains(ip)
}

// client checks every address it connects to (after DNS, so a name that
// points inside the network is refused too), uses no proxy and follows no
// redirects.
func (s *Service) client() *http.Client {
	if s.Client != nil {
		return s.Client
	}
	allow := s.AllowPrivate
	d := &net.Dialer{Timeout: 5 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		host, _, err := net.SplitHostPort(address)
		if err != nil {
			return err
		}
		ip, err := netip.ParseAddr(host)
		if err != nil || blocked(ip, allow) {
			return errBlockedAddr
		}
		return nil
	}}
	return &http.Client{
		Timeout: sendTimeout,
		Transport: &http.Transport{Proxy: nil, DialContext: d.DialContext, ForceAttemptHTTP2: true,
			TLSHandshakeTimeout: 5 * time.Second, ResponseHeaderTimeout: sendTimeout, MaxIdleConnsPerHost: 2, IdleConnTimeout: time.Minute},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// Sign is the X-Workdesk-Signature value: HMAC-SHA256 over
// "<timestamp>.<body>" with the webhook's secret.
func Sign(secret string, ts int64, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	fmt.Fprintf(m, "%d.", ts)
	m.Write(body)
	return "sha256=" + hex.EncodeToString(m.Sum(nil))
}

// Run delivers due webhooks until ctx ends: every few seconds, or at once
// when a change queues one.
func (s *Service) Run(ctx context.Context) {
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	var swept time.Time
	for {
		if err := s.DeliverDue(ctx); err != nil && ctx.Err() == nil {
			slog.Warn("webhooks", "err", err)
		}
		if time.Since(swept) > time.Hour {
			if _, err := s.DB.Exec(ctx, `DELETE FROM webhook_deliveries WHERE status <> 'pending' AND created_at < $1`, s.now().Add(-keepDeliveries)); err != nil && ctx.Err() == nil {
				slog.Warn("webhooks: clean up", "err", err)
			}
			swept = time.Now()
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-s.wakeup():
		}
	}
}

type claimed struct {
	id, hook int64
	event    string
	payload  []byte
	attempts int
}

// DeliverDue sends what is due: webhooks in parallel, each one's deliveries
// in order.
func (s *Service) DeliverDue(ctx context.Context) error {
	for {
		rows, err := s.DB.Query(ctx, `UPDATE webhook_deliveries SET attempts = attempts + 1, next_at = now() + make_interval(secs => $1)
			WHERE id IN (SELECT id FROM webhook_deliveries WHERE status = 'pending' AND next_at <= now()
			             ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED)
			RETURNING id, webhook_id, event, payload, attempts`, claimLease.Seconds(), claimBatch)
		if err != nil {
			return err
		}
		batch, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (claimed, error) {
			var c claimed
			return c, r.Scan(&c.id, &c.hook, &c.event, &c.payload, &c.attempts)
		})
		if err != nil || len(batch) == 0 {
			return err
		}
		byHook := map[int64][]claimed{}
		for _, c := range batch {
			byHook[c.hook] = append(byHook[c.hook], c)
		}
		var wg sync.WaitGroup
		for hook, list := range byHook {
			wg.Add(1)
			go func() {
				defer wg.Done()
				s.sendAll(ctx, hook, list)
			}()
		}
		wg.Wait()
		if len(batch) < claimBatch || ctx.Err() != nil {
			return ctx.Err()
		}
	}
}

func (s *Service) sendAll(ctx context.Context, hook int64, list []claimed) {
	var url string
	var secEnc, hdrEnc []byte
	if err := s.DB.QueryRow(ctx, `SELECT url, secret_enc, headers_enc FROM webhooks WHERE id=$1`, hook).Scan(&url, &secEnc, &hdrEnc); err != nil {
		slog.Warn("webhooks: load", "webhook", hook, "err", err)
		return
	}
	sec, err := s.Box.Open(secEnc, aad("secret", hook))
	if err != nil {
		slog.Warn("webhooks: secret", "webhook", hook, "err", err)
		return
	}
	headers, err := s.openHeaders(hook, hdrEnc)
	if err != nil {
		slog.Warn("webhooks: headers", "webhook", hook, "err", err)
		return
	}
	for _, c := range list {
		if ctx.Err() != nil {
			return
		}
		code, body, dur, sendErr := s.send(ctx, url, string(sec), headers, c)
		if err := s.record(ctx, hook, c, code, body, dur, sendErr); err != nil {
			slog.Warn("webhooks: record", "delivery", c.id, "err", err)
		}
	}
}

func (s *Service) send(ctx context.Context, url, sec string, headers []Header, c claimed) (int, string, time.Duration, error) {
	var payload map[string]any
	if err := json.Unmarshal(c.payload, &payload); err != nil {
		return 0, "", 0, err
	}
	payload["delivery_id"] = c.id
	body, err := json.Marshal(payload)
	if err != nil {
		return 0, "", 0, err
	}
	ts := s.now().Unix()
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return 0, "", 0, err
	}
	for _, h := range headers {
		req.Header.Set(h.Name, h.Value)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "workdesk-webhooks/1")
	req.Header.Set("X-Workdesk-Event", c.event)
	req.Header.Set("X-Workdesk-Delivery", strconv.FormatInt(c.id, 10))
	req.Header.Set("X-Workdesk-Timestamp", strconv.FormatInt(ts, 10))
	req.Header.Set("X-Workdesk-Signature", Sign(sec, ts, body))
	start := time.Now()
	resp, err := s.client().Do(req)
	if err != nil {
		return 0, "", time.Since(start), err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, responseKeep))
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, strings.ToValidUTF8(string(b), ""), time.Since(start), nil
}

// plainError says why a send failed without Go's wrapping.
func plainError(err error) string {
	var ne net.Error
	switch {
	case errors.Is(err, errBlockedAddr):
		return "Refused: the address is on a private, local or link-local network."
	case errors.As(err, &ne) && ne.Timeout():
		return fmt.Sprintf("No answer within %d seconds.", int(sendTimeout.Seconds()))
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return "The address's host name could not be found."
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) && opErr.Op == "dial" {
		return "Could not connect: " + opErr.Err.Error()
	}
	msg := err.Error()
	if len(msg) > 300 {
		msg = msg[:300]
	}
	return msg
}

func (s *Service) record(ctx context.Context, hook int64, c claimed, code int, body string, dur time.Duration, sendErr error) error {
	ms := int(dur.Milliseconds())
	var codePtr *int
	if code != 0 {
		codePtr = &code
	}
	errText := ""
	if sendErr != nil {
		errText = plainError(sendErr)
	} else if code < 200 || code > 299 {
		errText = fmt.Sprintf("The receiver answered %d %s.", code, http.StatusText(code))
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if errText == "" {
			if _, err := tx.Exec(ctx, `UPDATE webhook_deliveries SET status='ok', response_code=$2, response_body=$3, error='', duration_ms=$4, finished_at=now()
				WHERE id=$1`, c.id, codePtr, body, ms); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `UPDATE webhooks SET failing_since=NULL WHERE id=$1 AND failing_since IS NOT NULL`, hook)
			return err
		}
		if c.attempts < maxAttempts {
			_, err := tx.Exec(ctx, `UPDATE webhook_deliveries SET response_code=$2, response_body=$3, error=$4, duration_ms=$5, next_at=now() + make_interval(secs => $6)
				WHERE id=$1`, c.id, codePtr, body, errText, ms, backoff[c.attempts-1].Seconds())
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE webhook_deliveries SET status='failed', response_code=$2, response_body=$3, error=$4, duration_ms=$5, finished_at=now()
			WHERE id=$1`, c.id, codePtr, body, errText, ms); err != nil {
			return err
		}
		if c.event == "ping" {
			return nil
		}
		var since time.Time
		var name string
		var active bool
		if err := tx.QueryRow(ctx, `UPDATE webhooks SET failing_since = coalesce(failing_since, now()) WHERE id=$1 RETURNING failing_since, name, active`, hook).
			Scan(&since, &name, &active); err != nil {
			return err
		}
		if !active || time.Since(since) < disableAfter {
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE webhooks SET active=false, disabled_at=now() WHERE id=$1`, hook); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "webhook", hook, "disabled_automatically", map[string]any{"name": name,
			"reason": fmt.Sprintf("Every delivery failed for %d days.", int(disableAfter.Hours()/24))})
	})
}
