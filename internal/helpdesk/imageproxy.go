package helpdesk

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Remote images in email are blocked by default (tracking pixels). When the
// owner clicks "Show images", the message HTML is re-served with every remote
// image pointed at /api/image-proxy, signed per URL. The proxy fetches only
// public addresses (no SSRF into the VM, the VCN or the OCI metadata service),
// only images, size-capped, and never forwards cookies or the client IP.

const maxProxyImage = 5 << 20

var remoteSrcRe = regexp.MustCompile(`data-remote-src="([^"]+)"`)

func (s *Service) signURL(u string) string {
	m := hmac.New(sha256.New, s.ProxyKey)
	m.Write([]byte(u))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil)[:16])
}

func (s *Service) proxied(rawURL string) string {
	u := strings.ReplaceAll(rawURL, "&amp;", "&")
	if strings.HasPrefix(u, "//") {
		u = "https:" + u
	}
	return "/api/image-proxy?u=" + url.QueryEscape(u) + "&amp;s=" + s.signURL(u)
}

// MessageHTMLWithImages returns a message's sanitised HTML with remote images
// routed through the proxy.
func (s *Service) MessageHTMLWithImages(ctx context.Context, id int64) (string, error) {
	m, err := s.message(ctx, id)
	if err != nil {
		return "", err
	}
	return s.proxyImages(m.HTML), nil
}

// MessageBody is MessageHTMLWithImages plus the plain text (shown when a
// message has no HTML part).
func (s *Service) MessageBody(ctx context.Context, id int64) (html, text string, err error) {
	m, err := s.message(ctx, id)
	if err != nil {
		return "", "", err
	}
	return s.proxyImages(m.HTML), m.Text, nil
}

func (s *Service) proxyImages(html string) string {
	return remoteSrcRe.ReplaceAllStringFunc(html, func(match string) string {
		return `src="` + s.proxied(remoteSrcRe.FindStringSubmatch(match)[1]) + `"`
	})
}

// loadImages: emails are always shown in full. Remote images still go
// through the proxy, so senders never see the reader's IP or browser.
func (s *Service) loadImages(context.Context) bool { return true }

func publicAddr(a netip.Addr) bool {
	a = a.Unmap()
	if !a.IsValid() || a.IsLoopback() || a.IsPrivate() || a.IsLinkLocalUnicast() || a.IsLinkLocalMulticast() ||
		a.IsMulticast() || a.IsUnspecified() || a.IsInterfaceLocalMulticast() {
		return false
	}
	for _, p := range blockedPrefixes {
		if p.Contains(a) {
			return false
		}
	}
	return true
}

var blockedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("100.64.0.0/10"), // CGNAT
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"), // NAT64 can reach IPv4 internals
}

var errBlockedAddr = errors.New("destination address not allowed")

// proxyClient checks every connection's resolved IP at dial time, so DNS
// rebinding and redirects to internal hosts are refused too.
var proxyClient = &http.Client{
	Timeout: 10 * time.Second,
	Transport: &http.Transport{
		Proxy: nil,
		DialContext: (&net.Dialer{
			Timeout: 5 * time.Second,
			Control: func(network, address string, _ syscall.RawConn) error {
				ap, err := netip.ParseAddrPort(address)
				if err != nil || !publicAddr(ap.Addr()) {
					return errBlockedAddr
				}
				return nil
			},
		}).DialContext,
		MaxIdleConns:          4,
		IdleConnTimeout:       30 * time.Second,
		ResponseHeaderTimeout: 8 * time.Second,
	},
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 {
			return errors.New("too many redirects")
		}
		if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
			return errors.New("bad redirect scheme")
		}
		return nil
	},
}

var proxyImageTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/avif": true, "image/x-icon": true, "image/vnd.microsoft.icon": true}

func (h *Handler) imageProxy(w http.ResponseWriter, r *http.Request) {
	raw := r.URL.Query().Get("u")
	sig := r.URL.Query().Get("s")
	if raw == "" || !hmac.Equal([]byte(sig), []byte(h.Svc.signURL(raw))) {
		http.Error(w, "bad signature", http.StatusForbidden)
		return
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		http.Error(w, "bad url", http.StatusBadRequest)
		return
	}
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, u.String(), nil)
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; image-fetch)")
	req.Header.Set("Accept", "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9")
	resp, err := proxyClient.Do(req)
	if err != nil {
		http.Error(w, "fetch failed", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	ct, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if resp.StatusCode != http.StatusOK || !proxyImageTypes[ct] {
		http.Error(w, "not an image", http.StatusBadGateway)
		return
	}
	if resp.ContentLength > maxProxyImage {
		http.Error(w, "image too large", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = io.Copy(w, io.LimitReader(resp.Body, maxProxyImage))
}

func (h *Handler) messageHTML(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	html, text, err := h.Svc.MessageBody(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"html": html, "text": text})
}
