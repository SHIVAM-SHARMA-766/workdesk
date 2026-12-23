// Package auth implements team login, mandatory TOTP 2FA, recovery codes,
// sessions, roles and module access, invitations and password resets.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
)

const (
	CookieName  = "wd_session"
	maxFailures = 10
	lockoutFor  = 15 * time.Minute
	pendingTTL  = 10 * time.Minute // password ok, 2FA not yet
	touchEvery  = time.Minute
	totpIssuer  = "workdesk"
)

var (
	errInvalidLogin = httpx.NewError(http.StatusUnauthorized, "invalid_credentials", "Wrong email or password.")
	errLocked       = httpx.NewError(http.StatusTooManyRequests, "locked", "Too many failed attempts. Try again later.")
	errInvalidCode  = httpx.NewError(http.StatusUnauthorized, "invalid_code", "That code is not valid.")
	errMFAState     = httpx.NewError(http.StatusConflict, "mfa_state", "Two-factor setup is not in the expected state.")
)

type Service struct {
	DB         *pgxpool.Pool
	Box        *secret.Box
	SessionTTL time.Duration
	IdleTTL    time.Duration
	Now        func() time.Time
	// OffModules lists workspace-wide switched-off modules; nil means none.
	OffModules func(context.Context) []string
}

type User struct {
	ID          int64    `json:"id"`
	Email       string   `json:"email"`
	Name        string   `json:"name"`
	Role        string   `json:"role"`
	// RoleID and RoleName: the custom role, when they have one; Role is then
	// its base. RolePerms is what it holds and Permissions what they can
	// really use (filled for the browser only).
	RoleID      *int64   `json:"role_id"`
	RoleName    string   `json:"role_name"`
	RolePerms   []string `json:"-"`
	Permissions []string `json:"permissions"`
	Modules     []string `json:"modules"`
	// Off: modules switched off for the whole workspace (not sent; the
	// effective list already leaves them out).
	Off         []string `json:"-"`
	TOTPEnabled bool     `json:"totp_enabled"`
	NotifyEmail bool     `json:"notify_email"`
	// Away: not taking new work (round-robin skips them) until AwayUntil, or
	// until they switch back when AwayUntil is nil.
	Away      bool       `json:"away"`
	AwayUntil *time.Time `json:"away_until"`
	AwayNote  string     `json:"away_note"`
	// Signature is their own email signature, added to the replies they send.
	Signature string `json:"signature"`
	// Scopes narrows modules to some items (ticket projects, boards, spaces);
	// a module not in the map is unrestricted.
	Scopes map[string][]int64 `json:"scopes"`
}

type Session struct {
	ID        int64 // 0 for an API token
	UserID    int64
	MFAPassed bool
	User      User
	// Token is set when the request came with an API token, not a cookie.
	Token *TokenUse
}

// userCols are the person's columns a session or token loads (u: users,
// cr: their custom role); scan them with userDest and finish with fillUser.
const userCols = `u.email, u.totp_enabled, u.name, u.role, u.modules, u.status, u.scoped, u.notify_email,
	u.away, u.away_until, u.away_note, u.signature, u.role_id, coalesce(cr.name, ''), cr.permissions`

func userDest(u *User, status *string, scoped *[]string) []any {
	return []any{&u.Email, &u.TOTPEnabled, &u.Name, &u.Role, &u.Modules, status, scoped, &u.NotifyEmail,
		&u.Away, &u.AwayUntil, &u.AwayNote, &u.Signature, &u.RoleID, &u.RoleName, &u.RolePerms}
}

// fillUser completes a loaded person: switched-off modules, an away time
// that is over, and their item scopes.
func (s *Service) fillUser(ctx context.Context, sess *Session, scoped []string) error {
	if s.OffModules != nil {
		sess.User.Off = s.OffModules(ctx)
	}
	if sess.User.Away && sess.User.AwayUntil != nil && !sess.User.AwayUntil.After(s.now()) {
		sess.User.Away, sess.User.AwayUntil, sess.User.AwayNote = false, nil, "" // the away time is over
	}
	sess.User.ID = sess.UserID
	sess.User.Scopes = map[string][]int64{}
	if len(scoped) > 0 && !sess.User.IsAdmin() {
		var err error
		if sess.User.Scopes, err = s.loadScopes(ctx, sess.UserID, scoped); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// CreateOwner creates the single owner account. It refuses if any user exists.
func (s *Service) CreateOwner(ctx context.Context, email, password string) (int64, error) {
	email = strings.TrimSpace(email)
	if !strings.Contains(email, "@") {
		return 0, errors.New("invalid email")
	}
	hash, err := HashPassword(password)
	if err != nil {
		return 0, err
	}
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `LOCK TABLE users IN EXCLUSIVE MODE`); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			return errors.New("an owner already exists; invite more people from Settings → Agents")
		}
		return tx.QueryRow(ctx, `INSERT INTO users (email, password_hash, role, modules, status) VALUES ($1,$2,'owner',$3,'active') RETURNING id`,
			email, hash, AllModules).Scan(&id)
	})
	return id, err
}

// ResetPassword is a break-glass CLI operation: new password, 2FA wiped, all sessions revoked.
func (s *Service) ResetPassword(ctx context.Context, email, password string) error {
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var id int64
		err := tx.QueryRow(ctx, `UPDATE users SET password_hash=$2, totp_enabled=false, totp_secret_enc=NULL,
			totp_last_step=0, failed_logins=0, locked_until=NULL, updated_at=now() WHERE lower(email)=lower($1) RETURNING id`,
			email, hash).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("no user %q", email)
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM recovery_codes WHERE user_id=$1`, id); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", id, "password_reset_cli", nil)
	})
}

type LoginResult struct {
	Token string
	State string // "mfa_required" | "mfa_setup_required"
}

func (s *Service) Login(ctx context.Context, email, password, ua string) (*LoginResult, error) {
	var (
		id          int64
		hash        string
		totpEnabled bool
		failed      int
		lockedUntil *time.Time
		status      string
	)
	err := s.DB.QueryRow(ctx, `SELECT id, password_hash, totp_enabled, failed_logins, locked_until, status
		FROM users WHERE lower(email)=lower($1)`, strings.TrimSpace(email)).
		Scan(&id, &hash, &totpEnabled, &failed, &lockedUntil, &status)
	// Unknown, invited (no password yet) and deactivated accounts all get the
	// same answer and the same timing, so logins do not reveal who exists.
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && status != "active") {
		_, _ = VerifyPassword(dummyHash(), password)
		return nil, errInvalidLogin
	}
	if err != nil {
		return nil, err
	}
	if lockedUntil != nil && lockedUntil.After(s.now()) {
		return nil, errLocked
	}
	ok, err := VerifyPassword(hash, password)
	if err != nil {
		return nil, err
	}
	if !ok {
		if err := s.recordFailure(ctx, id, "login_failed"); err != nil {
			return nil, err
		}
		return nil, errInvalidLogin
	}
	if _, err := s.DB.Exec(ctx, `UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1`, id); err != nil {
		return nil, err
	}
	token, err := s.newSession(ctx, s.DB, id, false, ua, pendingTTL)
	if err != nil {
		return nil, err
	}
	_ = activity.Record(ctx, s.DB, "user", id, "login_password_ok", nil)
	state := "mfa_setup_required"
	if totpEnabled {
		state = "mfa_required"
	}
	return &LoginResult{Token: token, State: state}, nil
}

func (s *Service) recordFailure(ctx context.Context, userID int64, action string) error {
	var failed int
	err := s.DB.QueryRow(ctx, `UPDATE users SET failed_logins = failed_logins + 1 WHERE id=$1 RETURNING failed_logins`, userID).Scan(&failed)
	if err != nil {
		return err
	}
	if failed >= maxFailures {
		if _, err := s.DB.Exec(ctx, `UPDATE users SET failed_logins=0, locked_until=$2 WHERE id=$1`, userID, s.now().Add(lockoutFor)); err != nil {
			return err
		}
		_ = activity.Record(ctx, s.DB, "user", userID, "locked", map[string]any{"minutes": lockoutFor.Minutes()})
	}
	return activity.Record(ctx, s.DB, "user", userID, action, nil)
}

type queryer interface {
	activity.DBTX
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func (s *Service) newSession(ctx context.Context, q queryer, userID int64, mfa bool, ua string, ttl time.Duration) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	h := sha256.Sum256([]byte(token))
	var ip *string
	if a := httpx.ClientIP(ctx); a.IsValid() {
		v := a.String()
		ip = &v
	}
	if len(ua) > 256 {
		ua = ua[:256]
	}
	now := s.now() // one clock for both stamps (not the database's)
	_, err := q.Exec(ctx, `INSERT INTO sessions (token_hash, user_id, mfa_passed, ip, user_agent, expires_at, last_seen_at)
		VALUES ($1,$2,$3,$4::inet,$5,$6,$7)`, h[:], userID, mfa, ip, ua, now.Add(ttl), now)
	return token, err
}

// Lookup resolves a cookie token to a live session, sliding last_seen.
func (s *Service) Lookup(ctx context.Context, token string) (*Session, error) {
	if token == "" {
		return nil, nil
	}
	h := sha256.Sum256([]byte(token))
	var (
		sess     Session
		lastSeen time.Time
		expires  time.Time
	)
	var status string
	var scoped []string
	err := s.DB.QueryRow(ctx, `SELECT s.id, s.user_id, s.mfa_passed, s.last_seen_at, s.expires_at, `+userCols+`
		FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN custom_roles cr ON cr.id = u.role_id WHERE s.token_hash=$1`, h[:]).
		Scan(append([]any{&sess.ID, &sess.UserID, &sess.MFAPassed, &lastSeen, &expires}, userDest(&sess.User, &status, &scoped)...)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	now := s.now()
	if now.After(expires) || (sess.MFAPassed && now.Sub(lastSeen) > s.IdleTTL) || status != "active" {
		_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE id=$1`, sess.ID)
		return nil, nil
	}
	if now.Sub(lastSeen) > touchEvery {
		_, _ = s.DB.Exec(ctx, `UPDATE sessions SET last_seen_at=$2 WHERE id=$1`, sess.ID, now)
	}
	if err := s.fillUser(ctx, &sess, scoped); err != nil {
		return nil, err
	}
	return &sess, nil
}

// promote replaces a pending session with a fresh fully-authenticated one
// (new token defeats session fixation).
func (s *Service) promote(ctx context.Context, tx pgx.Tx, sess *Session, ua string) (string, error) {
	if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE id=$1`, sess.ID); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `UPDATE users SET last_login_at=now() WHERE id=$1`, sess.UserID); err != nil {
		return "", err
	}
	return s.newSession(ctx, tx, sess.UserID, true, ua, s.SessionTTL)
}

// VerifyMFA completes login with a TOTP or recovery code.
func (s *Service) VerifyMFA(ctx context.Context, sess *Session, code, ua string) (string, error) {
	if sess.MFAPassed || !sess.User.TOTPEnabled {
		return "", errMFAState
	}
	var token string
	var failed bool
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var (
			enc      []byte
			lastStep int64
			locked   *time.Time
		)
		if err := tx.QueryRow(ctx, `SELECT totp_secret_enc, totp_last_step, locked_until FROM users WHERE id=$1 FOR UPDATE`,
			sess.UserID).Scan(&enc, &lastStep, &locked); err != nil {
			return err
		}
		if locked != nil && locked.After(s.now()) {
			return errLocked
		}
		method := ""
		if strings.Contains(code, "-") || len(normaliseRecovery(code)) == 16 {
			tag, err := tx.Exec(ctx, `UPDATE recovery_codes SET used_at=now()
				WHERE id = (SELECT id FROM recovery_codes WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL LIMIT 1)`,
				sess.UserID, hashRecovery(code))
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 1 {
				method = "recovery_code"
			}
		} else {
			seed, err := s.Box.Open(enc, totpAAD(sess.UserID))
			if err != nil {
				return err
			}
			if step, ok := VerifyTOTP(seed, code, s.now(), lastStep); ok {
				if _, err := tx.Exec(ctx, `UPDATE users SET totp_last_step=$2 WHERE id=$1`, sess.UserID, step); err != nil {
					return err
				}
				method = "totp"
			}
		}
		if method == "" {
			failed = true
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET failed_logins=0 WHERE id=$1`, sess.UserID); err != nil {
			return err
		}
		var err error
		if token, err = s.promote(ctx, tx, sess, ua); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", sess.UserID, "login_ok", map[string]any{"method": method})
	})
	if err != nil {
		return "", err
	}
	if failed {
		if err := s.recordFailure(ctx, sess.UserID, "mfa_failed"); err != nil {
			return "", err
		}
		return "", errInvalidCode
	}
	return token, nil
}

func totpAAD(userID int64) []byte { return []byte(fmt.Sprintf("totp:user:%d", userID)) }

type TOTPSetup struct {
	Secret string `json:"secret"`
	URI    string `json:"uri"`
}

// BeginTOTP generates (or regenerates) an unconfirmed secret.
func (s *Service) BeginTOTP(ctx context.Context, sess *Session) (*TOTPSetup, error) {
	if sess.User.TOTPEnabled {
		return nil, errMFAState
	}
	seed, err := NewTOTPSecret()
	if err != nil {
		return nil, err
	}
	enc, err := s.Box.Seal(seed, totpAAD(sess.UserID))
	if err != nil {
		return nil, err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE users SET totp_secret_enc=$2, updated_at=now() WHERE id=$1 AND NOT totp_enabled`, sess.UserID, enc); err != nil {
		return nil, err
	}
	return &TOTPSetup{Secret: b32.EncodeToString(seed), URI: TOTPURI(seed, sess.User.Email, totpIssuer)}, nil
}

// ConfirmTOTP enables 2FA after the first valid code, issues recovery codes and
// upgrades the session.
func (s *Service) ConfirmTOTP(ctx context.Context, sess *Session, code, ua string) (string, []string, error) {
	if sess.User.TOTPEnabled {
		return "", nil, errMFAState
	}
	codes, err := NewRecoveryCodes()
	if err != nil {
		return "", nil, err
	}
	var token string
	var bad bool
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var enc []byte
		if err := tx.QueryRow(ctx, `SELECT totp_secret_enc FROM users WHERE id=$1 AND NOT totp_enabled FOR UPDATE`, sess.UserID).Scan(&enc); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return errMFAState
			}
			return err
		}
		if enc == nil {
			return errMFAState
		}
		seed, err := s.Box.Open(enc, totpAAD(sess.UserID))
		if err != nil {
			return err
		}
		step, ok := VerifyTOTP(seed, code, s.now(), 0)
		if !ok {
			bad = true
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET totp_enabled=true, totp_last_step=$2, updated_at=now() WHERE id=$1`, sess.UserID, step); err != nil {
			return err
		}
		if err := replaceRecovery(ctx, tx, sess.UserID, codes); err != nil {
			return err
		}
		if token, err = s.promote(ctx, tx, sess, ua); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", sess.UserID, "totp_enabled", nil)
	})
	if err != nil {
		return "", nil, err
	}
	if bad {
		if err := s.recordFailure(ctx, sess.UserID, "totp_setup_failed"); err != nil {
			return "", nil, err
		}
		return "", nil, errInvalidCode
	}
	return token, codes, nil
}

func replaceRecovery(ctx context.Context, tx pgx.Tx, userID int64, codes []string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM recovery_codes WHERE user_id=$1`, userID); err != nil {
		return err
	}
	for _, c := range codes {
		if _, err := tx.Exec(ctx, `INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1,$2)`, userID, hashRecovery(c)); err != nil {
			return err
		}
	}
	return nil
}

// RegenerateRecovery issues a fresh set of codes; requires a current TOTP code.
func (s *Service) RegenerateRecovery(ctx context.Context, sess *Session, code string) ([]string, error) {
	codes, err := NewRecoveryCodes()
	if err != nil {
		return nil, err
	}
	var bad bool
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var enc []byte
		var last int64
		if err := tx.QueryRow(ctx, `SELECT totp_secret_enc, totp_last_step FROM users WHERE id=$1 AND totp_enabled FOR UPDATE`,
			sess.UserID).Scan(&enc, &last); err != nil {
			return err
		}
		seed, err := s.Box.Open(enc, totpAAD(sess.UserID))
		if err != nil {
			return err
		}
		step, ok := VerifyTOTP(seed, code, s.now(), last)
		if !ok {
			bad = true
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET totp_last_step=$2 WHERE id=$1`, sess.UserID, step); err != nil {
			return err
		}
		if err := replaceRecovery(ctx, tx, sess.UserID, codes); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", sess.UserID, "recovery_codes_regenerated", nil)
	})
	if err != nil {
		return nil, err
	}
	if bad {
		return nil, errInvalidCode
	}
	return codes, nil
}

func (s *Service) RecoveryRemaining(ctx context.Context, userID int64) (int, error) {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT count(*) FROM recovery_codes WHERE user_id=$1 AND used_at IS NULL`, userID).Scan(&n)
	return n, err
}

func (s *Service) Logout(ctx context.Context, sess *Session) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM sessions WHERE id=$1`, sess.ID)
	return err
}

func (s *Service) LogoutAll(ctx context.Context, userID int64) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, userID)
	if err == nil {
		_ = activity.Record(ctx, s.DB, "user", userID, "logout_all", nil)
	}
	return err
}

// PurgeExpired deletes dead sessions; run periodically.
func (s *Service) PurgeExpired(ctx context.Context) (int64, error) {
	tag, err := s.DB.Exec(ctx, `DELETE FROM sessions WHERE expires_at < $1 OR (mfa_passed AND last_seen_at < $2)`,
		s.now(), s.now().Add(-s.IdleTTL))
	return tag.RowsAffected(), err
}
