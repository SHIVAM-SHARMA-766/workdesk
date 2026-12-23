package auth

import (
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Pages anyone can open without signing in (the help centre, shared pages,
// calendar feeds) are limited per address so one visitor or bot cannot load
// the server. Help-centre searches query the database, so they have a tighter
// limit of their own. Sign-in, password reset and invitations have the
// stricter rateLimited (10 a minute) instead.
const (
	publicPerMinute = 120
	searchPerMinute = 20
)

type publicLimits struct {
	pages  *ipLimiter
	search *ipLimiter
}

func newPublicLimits() publicLimits {
	return publicLimits{pages: newIPLimiter(publicPerMinute, time.Minute), search: newIPLimiter(searchPerMinute, time.Minute)}
}

// IsPublicPage reports whether a path is a page served without signing in.
func IsPublicPage(p string) bool {
	return p == "/help" || strings.HasPrefix(p, "/help/") || strings.HasPrefix(p, "/s/") || strings.HasPrefix(p, "/cal/")
}

// PublicLimit refuses an address that opens too many public pages in a
// minute, with a short plain page and Retry-After.
func (h *Handler) PublicLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if IsPublicPage(r.URL.Path) && !h.publicAllowed(r, time.Now()) {
			w.Header().Set("Retry-After", "60")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte("Too many requests from your address. Wait a minute, then try again.\n"))
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) publicAllowed(r *http.Request, now time.Time) bool {
	ip := httpx.ClientIP(r.Context())
	if !ip.IsValid() {
		ip = netip.IPv6Unspecified()
	}
	if !h.public.pages.allow(ip, now) {
		return false
	}
	if (r.URL.Path == "/help" || r.URL.Path == "/help/") && strings.TrimSpace(r.URL.Query().Get("q")) != "" {
		return h.public.search.allow(ip, now)
	}
	return true
}
