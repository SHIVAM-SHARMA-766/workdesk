package auth

import (
	"context"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type ctxKey struct{}

// FromContext returns the session attached by Middleware (nil if anonymous).
func FromContext(ctx context.Context) *Session { s, _ := ctx.Value(ctxKey{}).(*Session); return s }

// WithSession puts a session in the context, as the session middleware does
// (for handlers called directly in tests).
func WithSession(ctx context.Context, s *Session) context.Context { return context.WithValue(ctx, ctxKey{}, s) }

type Handler struct {
	Svc           *Service
	SecureCookies bool
	limiter       *ipLimiter
	tokenLimiter  *limiter[int64]
	public        publicLimits
	// Team mail: invitations and password resets.
	Mailer    Mailer
	PublicURL string
	OrgName   func(context.Context) string
	// Location is the workspace's time zone, for dates written into mail.
	Location func(context.Context) *time.Location
}

func NewHandler(svc *Service, secure bool) *Handler {
	return &Handler{Svc: svc, SecureCookies: secure, limiter: newIPLimiter(10, time.Minute), tokenLimiter: newLimiter[int64](tokenPerMinute, time.Minute), public: newPublicLimits()}
}

// Middleware refuses the API to addresses outside the IP restrictions, then
// attaches the session (if any) to the request context.
func (h *Handler) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") && !openAnywhere[r.URL.Path] {
			ok, err := h.Svc.IPAllowed(r.Context())
			if err == nil && !ok {
				err = errIPBlocked(httpx.ClientIP(r.Context()))
			}
			if err != nil {
				httpx.Fail(w, r, err)
				return
			}
		}
		// A request with an API token is that token's, whatever cookies it has.
		if tok, ok := bearer(r); ok {
			sess, err := h.Svc.LookupToken(r.Context(), tok)
			switch {
			case err != nil:
				httpx.Fail(w, r, err)
			case sess == nil:
				w.Header().Set("WWW-Authenticate", `Bearer realm="workdesk"`)
				httpx.Fail(w, r, errBadToken)
			case !h.tokenLimiter.allow(sess.Token.ID, time.Now()):
				w.Header().Set("Retry-After", "60")
				httpx.Fail(w, r, errTokenLimit)
			default:
				next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, sess)))
			}
			return
		}
		c, err := r.Cookie(CookieName)
		if err == nil {
			sess, err := h.Svc.Lookup(r.Context(), c.Value)
			if err != nil {
				httpx.Fail(w, r, err)
				return
			}
			if sess != nil {
				r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, sess))
			} else {
				h.clearCookie(w)
			}
		}
		next.ServeHTTP(w, r)
	})
}

// Require wraps handlers that need a fully authenticated (password + 2FA) session.
func Require(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s := FromContext(r.Context()); s == nil || !s.MFAPassed {
			httpx.Fail(w, r, httpx.ErrUnauthorized)
			return
		}
		next(w, r)
	}
}

// requirePending wraps handlers for the password-ok-but-no-2FA-yet stage.
func requirePending(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s := FromContext(r.Context()); s == nil || s.MFAPassed {
			httpx.Fail(w, r, httpx.ErrUnauthorized)
			return
		}
		next(w, r)
	}
}

func (h *Handler) Routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/login", h.rateLimited(h.login))
	mux.HandleFunc("POST /api/auth/mfa", h.rateLimited(requirePending(h.mfa)))
	mux.HandleFunc("POST /api/auth/totp/setup", requirePending(h.totpSetup))
	mux.HandleFunc("POST /api/auth/totp/confirm", h.rateLimited(requirePending(h.totpConfirm)))
	mux.HandleFunc("GET /api/auth/me", h.me)
	mux.HandleFunc("POST /api/auth/logout", h.logout)
	mux.HandleFunc("POST /api/auth/logout-all", Require(h.logoutAll))
	mux.HandleFunc("POST /api/auth/logout-others", Require(h.signOutOthers))
	mux.HandleFunc("GET /api/auth/devices", Require(h.devices))
	mux.HandleFunc("DELETE /api/auth/devices/{id}", Require(h.signOutDevice))
	mux.HandleFunc("POST /api/auth/recovery-codes", h.rateLimited(Require(h.regenRecovery)))
}

func (h *Handler) setCookie(w http.ResponseWriter, token string, maxAge time.Duration) {
	http.SetCookie(w, &http.Cookie{
		Name: CookieName, Value: token, Path: "/", MaxAge: int(maxAge.Seconds()),
		HttpOnly: true, Secure: h.SecureCookies, SameSite: http.SameSiteStrictMode,
	})
}

func (h *Handler) clearCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: CookieName, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: h.SecureCookies, SameSite: http.SameSiteStrictMode})
}

func (h *Handler) login(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	res, err := h.Svc.Login(r.Context(), in.Email, in.Password, r.UserAgent())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.setCookie(w, res.Token, pendingTTL)
	httpx.JSON(w, http.StatusOK, map[string]string{"state": res.State})
}

func (h *Handler) mfa(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code string `json:"code"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	token, err := h.Svc.VerifyMFA(r.Context(), FromContext(r.Context()), in.Code, r.UserAgent())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.setCookie(w, token, h.Svc.SessionTTL)
	httpx.JSON(w, http.StatusOK, map[string]string{"state": "ok"})
}

func (h *Handler) totpSetup(w http.ResponseWriter, r *http.Request) {
	setup, err := h.Svc.BeginTOTP(r.Context(), FromContext(r.Context()))
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, setup)
}

func (h *Handler) totpConfirm(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code string `json:"code"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	token, codes, err := h.Svc.ConfirmTOTP(r.Context(), FromContext(r.Context()), in.Code, r.UserAgent())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.setCookie(w, token, h.Svc.SessionTTL)
	httpx.JSON(w, http.StatusOK, map[string]any{"recovery_codes": codes})
}

func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	if ok, err := h.Svc.IPAllowed(r.Context()); err != nil {
		httpx.Fail(w, r, err)
		return
	} else if !ok {
		httpx.JSON(w, http.StatusOK, map[string]any{"state": "ip_blocked", "ip": httpx.ClientIP(r.Context()).String()})
		return
	}
	s := FromContext(r.Context())
	if s == nil {
		httpx.JSON(w, http.StatusOK, map[string]any{"state": "anonymous"})
		return
	}
	state := "ok"
	switch {
	case !s.MFAPassed && s.User.TOTPEnabled:
		state = "mfa_required"
	case !s.MFAPassed:
		state = "mfa_setup_required"
	}
	out := map[string]any{"state": state}
	if s.MFAPassed {
		n, err := h.Svc.RecoveryRemaining(r.Context(), s.UserID)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		u := s.User
		u.Permissions = u.EffectivePermissions() // before Modules narrows
		u.Modules = u.EffectiveModules()
		out["user"] = u
		out["recovery_codes_remaining"] = n
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	if s := FromContext(r.Context()); s != nil {
		if err := h.Svc.Logout(r.Context(), s); err != nil {
			httpx.Fail(w, r, err)
			return
		}
	}
	h.clearCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) logoutAll(w http.ResponseWriter, r *http.Request) {
	if err := h.Svc.LogoutAll(r.Context(), FromContext(r.Context()).UserID); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.clearCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) regenRecovery(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code string `json:"code"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	codes, err := h.Svc.RegenerateRecovery(r.Context(), FromContext(r.Context()), in.Code)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"recovery_codes": codes})
}

func (h *Handler) rateLimited(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !h.limiter.allow(httpx.ClientIP(r.Context()), time.Now()) {
			w.Header().Set("Retry-After", "60")
			httpx.Fail(w, r, httpx.NewError(http.StatusTooManyRequests, "rate_limited", "Too many attempts. Wait a minute."))
			return
		}
		next(w, r)
	}
}

// limiter is a fixed-window counter per key (an IP, a token); enough for one
// server.
type limiter[K comparable] struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	hits   map[K]*window
	sweep  time.Time
}

type ipLimiter = limiter[netip.Addr]

type window struct {
	start time.Time
	n     int
}

func newIPLimiter(max int, w time.Duration) *ipLimiter { return newLimiter[netip.Addr](max, w) }

func newLimiter[K comparable](max int, w time.Duration) *limiter[K] {
	return &limiter[K]{max: max, window: w, hits: map[K]*window{}}
}

func (l *limiter[K]) allow(ip K, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.sweep) > l.window {
		for k, v := range l.hits {
			if now.Sub(v.start) > l.window {
				delete(l.hits, k)
			}
		}
		l.sweep = now
	}
	win := l.hits[ip]
	if win == nil || now.Sub(win.start) > l.window {
		l.hits[ip] = &window{start: now, n: 1}
		return true
	}
	win.n++
	return win.n <= l.max
}
