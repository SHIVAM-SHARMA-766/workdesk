// Package httpx holds HTTP helpers and middleware shared by all modules.
package httpx

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"runtime/debug"
	"strings"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/metrics"
)

const maxBody = 1 << 20 // 1 MiB for JSON APIs; uploads get their own limit.

// Error is an API error with a stable machine code and a user-facing message.
type Error struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func NewError(status int, code, msg string) *Error { return &Error{status, code, msg} }

var (
	ErrUnauthorized = NewError(http.StatusUnauthorized, "unauthorized", "Sign in required.")
	ErrForbidden    = NewError(http.StatusForbidden, "forbidden", "Not allowed.")
	ErrNotFound     = NewError(http.StatusNotFound, "not_found", "Not found.")
)

func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

// Fail writes err as JSON. Unknown errors are logged and hidden behind a 500.
func Fail(w http.ResponseWriter, r *http.Request, err error) {
	var e *Error
	if errors.As(err, &e) {
		JSON(w, e.Status, map[string]any{"error": e})
		return
	}
	slog.ErrorContext(r.Context(), "request failed", "err", err, "path", r.URL.Path, "request_id", RequestID(r.Context()))
	JSON(w, http.StatusInternalServerError, map[string]any{"error": &Error{Code: "internal", Message: "Something went wrong."}})
}

// Decode reads a JSON body into dst, rejecting unknown fields and oversized bodies.
func Decode(w http.ResponseWriter, r *http.Request, dst any) error {
	return DecodeLimit(w, r, dst, maxBody)
}

// DecodeLimit is Decode with a custom size limit (e.g. drawing scenes).
func DecodeLimit(w http.ResponseWriter, r *http.Request, dst any, limit int64) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return NewError(http.StatusBadRequest, "bad_request", "Invalid JSON body.")
	}
	if dec.Decode(&struct{}{}) != io.EOF {
		return NewError(http.StatusBadRequest, "bad_request", "Body must contain a single JSON object.")
	}
	return nil
}

type ctxKey int

const (
	keyRequestID ctxKey = iota
	keyClientIP
)

func RequestID(ctx context.Context) string { s, _ := ctx.Value(keyRequestID).(string); return s }

func ClientIP(ctx context.Context) netip.Addr { a, _ := ctx.Value(keyClientIP).(netip.Addr); return a }

type statusRecorder struct {
	http.ResponseWriter
	status int
	bytes  int
}

func (s *statusRecorder) WriteHeader(code int) { s.status = code; s.ResponseWriter.WriteHeader(code) }
func (s *statusRecorder) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	n, err := s.ResponseWriter.Write(b)
	s.bytes += n
	return n, err
}
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// Chain applies middleware so the first listed runs outermost.
func Chain(h http.Handler, mw ...func(http.Handler) http.Handler) http.Handler {
	for i := len(mw) - 1; i >= 0; i-- {
		h = mw[i](h)
	}
	return h
}

// Base sets request id and client IP, recovers panics, logs and records metrics.
func Base(trusted []netip.Prefix) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			rid := r.Header.Get("X-Request-Id")
			if rid == "" || len(rid) > 64 {
				b := make([]byte, 8)
				_, _ = rand.Read(b)
				rid = hex.EncodeToString(b)
			}
			ip := clientIP(r, trusted)
			ctx := context.WithValue(context.WithValue(r.Context(), keyRequestID, rid), keyClientIP, ip)
			r = r.WithContext(ctx)
			w.Header().Set("X-Request-Id", rid)
			rec := &statusRecorder{ResponseWriter: w}

			defer func() {
				if p := recover(); p != nil {
					slog.ErrorContext(ctx, "panic", "panic", p, "stack", string(debug.Stack()), "request_id", rid)
					if rec.status == 0 {
						JSON(rec, http.StatusInternalServerError, map[string]any{"error": &Error{Code: "internal", Message: "Something went wrong."}})
					}
				}
				dur := time.Since(start)
				metrics.ObserveRequest(routeLabel(r), rec.status, dur)
				if r.URL.Path != "/healthz" {
					slog.InfoContext(ctx, "http", "method", r.Method, "path", r.URL.Path, "status", rec.status,
						"bytes", rec.bytes, "dur_ms", dur.Milliseconds(), "ip", ip.String(), "request_id", rid)
				}
			}()
			next.ServeHTTP(rec, r)
		})
	}
}

func routeLabel(r *http.Request) string {
	if r.Pattern != "" {
		return r.Pattern
	}
	if strings.HasPrefix(r.URL.Path, "/api/") {
		return "api_unmatched"
	}
	return "static"
}

func clientIP(r *http.Request, trusted []netip.Prefix) netip.Addr {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}
	}
	peer = peer.Unmap()
	if !inAny(peer, trusted) {
		return peer
	}
	// Walk X-Forwarded-For right to left, skipping trusted hops.
	xff := r.Header.Values("X-Forwarded-For")
	parts := strings.Split(strings.Join(xff, ","), ",")
	for i := len(parts) - 1; i >= 0; i-- {
		a, err := netip.ParseAddr(strings.TrimSpace(parts[i]))
		if err != nil {
			break
		}
		a = a.Unmap()
		if !inAny(a, trusted) {
			return a
		}
	}
	return peer
}

func inAny(a netip.Addr, ps []netip.Prefix) bool {
	for _, p := range ps {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// AllowIPs rejects clients outside the allowlist. Empty list allows everyone.
func AllowIPs(allowed []netip.Prefix) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if len(allowed) == 0 {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/healthz" || inAny(ClientIP(r.Context()), allowed) {
				next.ServeHTTP(w, r)
				return
			}
			http.Error(w, "forbidden", http.StatusForbidden)
		})
	}
}

// SecurityHeaders sets conservative defaults. Caddy adds HSTS at the edge.
func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Content-Security-Policy", strings.Join([]string{
			"default-src 'self'",
			"script-src 'self'",
			"style-src 'self' 'unsafe-inline'", // Excalidraw and Radix inject inline styles
			"img-src 'self' data: blob:",
			"font-src 'self' data:",
			"connect-src 'self'",
			"frame-ancestors 'none'",
			"base-uri 'self'",
			"form-action 'self'",
			"object-src 'none'",
		}, "; "))
		next.ServeHTTP(w, r)
	})
}

// RawUploadAllowed lets specific endpoints accept non-JSON bodies (images).
// The X-Workdesk header is still required, which is what stops CSRF.
var RawUploadAllowed = func(*http.Request) bool { return false }

// RequireJSON blocks cross-site form posts: state-changing API calls must send
// application/json, which a plain HTML form cannot do without a CORS preflight.
func RequireJSON(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			if r.ContentLength != 0 || r.Header.Get("Content-Type") != "" {
				mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
				upload := (r.URL.Path == "/api/uploads" && mt == "multipart/form-data") || RawUploadAllowed(r)
				if mt != "application/json" && !upload {
					Fail(w, r, NewError(http.StatusUnsupportedMediaType, "unsupported_media_type", "Use application/json."))
					return
				}
			}
			// A cross-site page cannot send an Authorization header without
			// asking first (and is never allowed), so API tokens skip it.
			if r.Header.Get("X-Workdesk") != "1" && !strings.HasPrefix(strings.ToLower(r.Header.Get("Authorization")), "bearer ") {
				Fail(w, r, NewError(http.StatusForbidden, "csrf", "Missing X-Workdesk header."))
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
