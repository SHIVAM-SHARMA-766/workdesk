package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// API tokens: a person makes one under Settings → API tokens and scripts send
// it as "Authorization: Bearer wd_…". It acts as that person (role, modules,
// clients, IP restrictions all apply), read-only unless made to write. It
// cannot manage sign-in, sessions or tokens: /api/auth/ answers only "me".

const (
	tokenPrefix    = "wd_"
	maxTokens      = 20
	tokenPerMinute = 300
)

// TokenExpiries are the lifetimes offered, in days (0 = never expires).
var TokenExpiries = map[int]bool{7: true, 30: true, 90: true, 365: true, 0: true}

// TokenUse is the token behind a request.
type TokenUse struct {
	ID    int64
	Name  string
	Write bool
}

var (
	errBadToken    = httpx.NewError(http.StatusUnauthorized, "invalid_token", "This API token is not valid. It may have expired or been revoked.")
	errReadToken   = httpx.NewError(http.StatusForbidden, "read_only_token", "This API token can only read. Make one that can also write.")
	errTokenAuth   = httpx.NewError(http.StatusForbidden, "not_with_token", "Sign-in, sessions and tokens cannot be managed with an API token.")
	errTokenExport = httpx.NewError(http.StatusForbidden, "not_with_token", "Workspace exports are made and downloaded in the browser, not with an API token.")
	errTokenLimit  = httpx.NewError(http.StatusTooManyRequests, "rate_limited", "Too many requests with this token. Wait a minute.")
)

// bearer returns the token in an Authorization header ("" when none).
func bearer(r *http.Request) (string, bool) {
	h := r.Header.Get("Authorization")
	if h == "" {
		return "", false
	}
	scheme, tok, _ := strings.Cut(h, " ")
	if !strings.EqualFold(scheme, "Bearer") {
		return "", true
	}
	return strings.TrimSpace(tok), true
}

// LookupToken resolves an API token to its owner, nil when it is unknown,
// expired or its owner is not active.
func (s *Service) LookupToken(ctx context.Context, token string) (*Session, error) {
	if !strings.HasPrefix(token, tokenPrefix) || len(token) > 100 {
		return nil, nil
	}
	h := sha256.Sum256([]byte(token))
	var (
		sess     = Session{MFAPassed: true, Token: &TokenUse{}}
		expires  *time.Time
		lastUsed *time.Time
		status   string
		scoped   []string
	)
	err := s.DB.QueryRow(ctx, `SELECT t.id, t.name, t.can_write, t.user_id, t.expires_at, t.last_used_at, `+userCols+`
		FROM api_tokens t JOIN users u ON u.id = t.user_id LEFT JOIN custom_roles cr ON cr.id = u.role_id WHERE t.token_hash=$1`, h[:]).
		Scan(append([]any{&sess.Token.ID, &sess.Token.Name, &sess.Token.Write, &sess.UserID, &expires, &lastUsed}, userDest(&sess.User, &status, &scoped)...)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	now := s.now()
	if (expires != nil && !now.Before(*expires)) || status != "active" {
		return nil, nil
	}
	if lastUsed == nil || now.Sub(*lastUsed) > touchEvery {
		var ip *string
		if a := httpx.ClientIP(ctx); a.IsValid() {
			v := a.String()
			ip = &v
		}
		_, _ = s.DB.Exec(ctx, `UPDATE api_tokens SET last_used_at=$2, last_used_ip=$3::inet WHERE id=$1`, sess.Token.ID, now, ip)
	}
	if err := s.fillUser(ctx, &sess, scoped); err != nil {
		return nil, err
	}
	return &sess, nil
}

// Token is one API token as its owner (or an admin) sees it.
type Token struct {
	ID         int64      `json:"id"`
	Name       string     `json:"name"`
	Prefix     string     `json:"prefix"`
	Write      bool       `json:"write"`
	ExpiresAt  *time.Time `json:"expires_at"`
	LastUsedAt *time.Time `json:"last_used_at"`
	LastUsedIP string     `json:"last_used_ip"`
	CreatedAt  time.Time  `json:"created_at"`
	UserID     int64      `json:"user_id"`
	Owner      string     `json:"owner"`
}

type TokenInput struct {
	Name    string `json:"name"`
	Write   bool   `json:"write"`
	Expires int    `json:"expires_days"`
}

// CreateToken makes a token for the signed-in person and returns it with its
// secret, which is never shown again.
func (s *Service) CreateToken(ctx context.Context, sess *Session, in TokenInput) (*Token, string, error) {
	name := strings.Join(strings.Fields(in.Name), " ")
	switch {
	case name == "" || len([]rune(name)) > 60:
		return nil, "", httpx.NewError(http.StatusBadRequest, "invalid_name", "Give the token a name of up to 60 characters, such as what will use it.")
	case !TokenExpiries[in.Expires]:
		return nil, "", httpx.NewError(http.StatusBadRequest, "invalid_expiry", "Pick when the token expires from the list.")
	case in.Write && sess.User.Role == RoleViewer:
		return nil, "", httpx.NewError(http.StatusBadRequest, "read_only_role", "Your role can only read, so your tokens can only read too.")
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return nil, "", err
	}
	secret := tokenPrefix + base64.RawURLEncoding.EncodeToString(raw)
	h := sha256.Sum256([]byte(secret))
	var expires *time.Time
	if in.Expires > 0 {
		t := s.now().Add(time.Duration(in.Expires) * 24 * time.Hour)
		expires = &t
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM (SELECT 1 FROM api_tokens WHERE user_id=$1 FOR UPDATE) t`, sess.UserID).Scan(&n); err != nil {
			return err
		}
		if n >= maxTokens {
			return httpx.NewError(http.StatusConflict, "too_many", "You have 20 tokens. Revoke one you no longer use first.")
		}
		if err := tx.QueryRow(ctx, `INSERT INTO api_tokens (user_id, name, prefix, token_hash, can_write, expires_at, created_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, sess.UserID, name, secret[:10], h[:], in.Write, expires, s.now()).Scan(&id); err != nil {
			return err
		}
		access := "read"
		if in.Write {
			access = "read and write"
		}
		return activity.Record(ctx, tx, "user", sess.UserID, "api_token_created", map[string]any{"token": name, "access": access, "expires": expiryWords(in.Expires)})
	})
	if err != nil {
		return nil, "", err
	}
	t, err := s.token(ctx, id)
	return t, secret, err
}

func expiryWords(days int) string {
	if days == 0 {
		return "never"
	}
	return "in " + strconv.Itoa(days) + " days"
}

const tokenCols = `t.id, t.name, t.prefix, t.can_write, t.expires_at, t.last_used_at, coalesce(host(t.last_used_ip), ''), t.created_at,
	t.user_id, coalesce(nullif(u.name, ''), u.email)`

func (s *Service) token(ctx context.Context, id int64) (*Token, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+tokenCols+` FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.id=$1`, id)
	if err != nil {
		return nil, err
	}
	return pgx.CollectOneRow(rows, pgx.RowToAddrOfStructByPos[Token])
}

// Tokens lists the person's tokens, or everyone's for an admin who asks.
func (s *Service) Tokens(ctx context.Context, sess *Session, everyone bool) ([]Token, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+tokenCols+` FROM api_tokens t JOIN users u ON u.id = t.user_id
		WHERE ($2 OR t.user_id = $1) ORDER BY t.created_at DESC, t.id DESC`, sess.UserID, everyone && sess.User.IsAdmin())
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Token])
	if out == nil {
		out = []Token{}
	}
	return out, err
}

// RevokeToken deletes one of the person's tokens; admins may revoke anyone's.
func (s *Service) RevokeToken(ctx context.Context, sess *Session, id int64) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var owner int64
		var name string
		err := tx.QueryRow(ctx, `DELETE FROM api_tokens WHERE id=$1 AND (user_id=$2 OR $3) RETURNING user_id, name`, id, sess.UserID, sess.User.IsAdmin()).Scan(&owner, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.ErrNotFound
		}
		if err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", owner, "api_token_revoked", map[string]any{"token": name})
	})
}

func (h *Handler) tokenRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/auth/tokens", Require(func(w http.ResponseWriter, r *http.Request) {
		items, err := h.Svc.Tokens(r.Context(), FromContext(r.Context()), r.URL.Query().Get("all") == "1")
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
	}))
	mux.HandleFunc("POST /api/auth/tokens", Require(func(w http.ResponseWriter, r *http.Request) {
		var in TokenInput
		if err := httpx.Decode(w, r, &in); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		t, secret, err := h.Svc.CreateToken(r.Context(), FromContext(r.Context()), in)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusCreated, map[string]any{"token": t, "secret": secret})
	}))
	mux.HandleFunc("DELETE /api/auth/tokens/{id}", Require(func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err == nil {
			err = h.Svc.RevokeToken(r.Context(), FromContext(r.Context()), id)
		} else {
			err = httpx.ErrNotFound
		}
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}
