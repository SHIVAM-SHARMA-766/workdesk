package helpdesk

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-sasl"
	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Signing a mailbox in with its Google or Microsoft account (OAuth 2.0 with
// PKCE) instead of an app password. Each workspace registers its own OAuth
// app, so nothing goes through a third party and nothing costs money. The
// refresh token is stored sealed in mailboxes.password_enc; access tokens
// live in memory and are renewed shortly before they expire.

type oauthProvider struct {
	authURL, tokenURL  string // {tenant} is replaced for Microsoft
	scope              string
	imapHost, smtpHost string
	imapPort, smtpPort int
}

var oauthProviders = map[string]oauthProvider{
	"google": {
		authURL:  "https://accounts.google.com/o/oauth2/v2/auth",
		tokenURL: "https://oauth2.googleapis.com/token",
		scope:    "https://mail.google.com/ openid email",
		imapHost: "imap.gmail.com", imapPort: 993, smtpHost: "smtp.gmail.com", smtpPort: 587,
	},
	"microsoft": {
		authURL:  "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize",
		tokenURL: "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token",
		scope:    "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email",
		imapHost: "outlook.office365.com", imapPort: 993, smtpHost: "smtp.office365.com", smtpPort: 587,
	},
}

var oauthLabel = map[string]string{"google": "Google", "microsoft": "Microsoft"}

// OAuthCallbackPath is the page the provider sends the browser back to. It
// is a page, not an API endpoint: the session cookie is SameSite=Strict, so
// it is not sent on the provider's redirect, but it is on the page's own
// request that finishes the sign-in.
const OAuthCallbackPath = "/settings/mailboxes/oauth/callback"

const oauthStateTTL = 15 * time.Minute

func (m *Mailbox) oauth() bool { return m.AuthMethod == "google" || m.AuthMethod == "microsoft" }

// xoauth2 is the SASL mechanism Gmail and Outlook take a bearer token with.
func xoauth2(user, token string) sasl.Client { return &xoauth2Client{user, token} }

type xoauth2Client struct{ user, token string }

func (a *xoauth2Client) Start() (string, []byte, error) {
	return "XOAUTH2", []byte("user=" + a.user + "\x01auth=Bearer " + a.token + "\x01\x01"), nil
}

// Next answers the server's error details (a JSON challenge) with an empty
// line, after which the server reports the failure.
func (a *xoauth2Client) Next([]byte) ([]byte, error) { return []byte{}, nil }

// ---- the workspace's OAuth apps ----

type OAuthApp struct {
	Provider   string    `json:"provider"`
	ClientID   string    `json:"client_id"`
	Tenant     string    `json:"tenant"`
	Configured bool      `json:"configured"`
	UpdatedAt  time.Time `json:"updated_at"`
	// Mailboxes signed in through it.
	Mailboxes int `json:"mailboxes"`
}

type OAuthAppInput struct {
	ClientID string `json:"client_id"`
	// ClientSecret: "" keeps the stored one.
	ClientSecret string `json:"client_secret"`
	Tenant       string `json:"tenant"`
}

func oauthAppAAD(provider string) []byte { return []byte("oauth-app:" + provider) }

func (s *Service) OAuthApps(ctx context.Context) ([]OAuthApp, error) {
	out := []OAuthApp{}
	for _, p := range []string{"google", "microsoft"} {
		a := OAuthApp{Provider: p}
		err := s.DB.QueryRow(ctx, `SELECT client_id, tenant, updated_at FROM oauth_apps WHERE provider=$1`, p).Scan(&a.ClientID, &a.Tenant, &a.UpdatedAt)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		a.Configured = err == nil
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM mailboxes WHERE auth_method=$1`, p).Scan(&a.Mailboxes); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, nil
}

var tenantRe = regexp.MustCompile(`^[A-Za-z0-9.-]{1,100}$`)

func (s *Service) SaveOAuthApp(ctx context.Context, provider string, in OAuthAppInput) error {
	if _, ok := oauthProviders[provider]; !ok {
		return httpx.ErrNotFound
	}
	in.ClientID, in.ClientSecret, in.Tenant = strings.TrimSpace(in.ClientID), strings.TrimSpace(in.ClientSecret), strings.TrimSpace(in.Tenant)
	if in.ClientID == "" || len(in.ClientID) > 300 || strings.ContainsAny(in.ClientID, " \t\n") {
		return badRequest("Paste the client ID from the console.")
	}
	if len(in.ClientSecret) > 500 {
		return badRequest("That client secret is too long.")
	}
	if provider != "microsoft" {
		in.Tenant = ""
	} else if in.Tenant != "" && !tenantRe.MatchString(in.Tenant) {
		return badRequest("The tenant is a directory id or a domain such as contoso.onmicrosoft.com; leave it empty for any account.")
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var enc []byte
		if in.ClientSecret != "" {
			var err error
			if enc, err = s.Box.Seal([]byte(in.ClientSecret), oauthAppAAD(provider)); err != nil {
				return err
			}
		} else if err := tx.QueryRow(ctx, `SELECT secret_enc FROM oauth_apps WHERE provider=$1`, provider).Scan(&enc); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return badRequest("Paste the client secret too.")
			}
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO oauth_apps (provider, client_id, secret_enc, tenant) VALUES ($1,$2,$3,$4)
			ON CONFLICT (provider) DO UPDATE SET client_id=EXCLUDED.client_id, secret_enc=EXCLUDED.secret_enc, tenant=EXCLUDED.tenant, updated_at=now()`,
			provider, in.ClientID, enc, in.Tenant); err != nil {
			return err
		}
		s.tokens.clear()
		return activity.Record(ctx, tx, "settings", 0, "oauth_app_saved", map[string]any{"provider": provider})
	})
}

func (s *Service) DeleteOAuthApp(ctx context.Context, provider string) error {
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM mailboxes WHERE auth_method=$1`, provider).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return httpx.NewError(http.StatusConflict, "in_use", fmt.Sprintf("%d mailbox%s sign%s in with it. Disconnect %s or switch %s to an app password first.",
			n, map[bool]string{true: "es", false: ""}[n != 1], map[bool]string{true: "", false: "s"}[n != 1], map[bool]string{true: "them", false: "it"}[n != 1], map[bool]string{true: "them", false: "it"}[n != 1]))
	}
	tag, err := s.DB.Exec(ctx, `DELETE FROM oauth_apps WHERE provider=$1`, provider)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpx.ErrNotFound
	}
	s.tokens.clear()
	return activity.Record(ctx, s.DB, "settings", 0, "oauth_app_removed", map[string]any{"provider": provider})
}

type oauthApp struct{ clientID, secret, tenant string }

func (s *Service) oauthApp(ctx context.Context, provider string) (*oauthApp, error) {
	var a oauthApp
	var enc []byte
	if err := s.DB.QueryRow(ctx, `SELECT client_id, secret_enc, tenant FROM oauth_apps WHERE provider=$1`, provider).Scan(&a.clientID, &enc, &a.tenant); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, badRequest(fmt.Sprintf("Sign-in with %s is not set up. Add its OAuth app in Settings → Mailboxes → Sign-in apps.", oauthLabel[provider]))
		}
		return nil, err
	}
	pt, err := s.Box.Open(enc, oauthAppAAD(provider))
	if err != nil {
		return nil, fmt.Errorf("decrypt oauth secret: %w", err)
	}
	a.secret = string(pt)
	return &a, nil
}

func (a *oauthApp) endpoint(u string) string {
	t := a.tenant
	if t == "" {
		t = "common"
	}
	return strings.ReplaceAll(u, "{tenant}", url.PathEscape(t))
}

func (s *Service) RedirectURI() string {
	return strings.TrimRight(s.PublicURL, "/") + OAuthCallbackPath
}

// ---- signing in ----

type OAuthStart struct {
	Provider string `json:"provider"`
	// MailboxID: sign an existing mailbox in again (or switch it from an
	// app password); 0 connects a new one with Options.
	MailboxID int64        `json:"mailbox_id"`
	Options   MailboxInput `json:"options"`
}

func randomToken(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// StartOAuth returns the provider's sign-in page to send the browser to.
func (s *Service) StartOAuth(ctx context.Context, in OAuthStart) (string, error) {
	p, ok := oauthProviders[in.Provider]
	if !ok {
		return "", badRequest("Choose Google or Microsoft.")
	}
	app, err := s.oauthApp(ctx, in.Provider)
	if err != nil {
		return "", err
	}
	hint := ""
	if in.MailboxID != 0 {
		mb, err := s.Mailbox(ctx, in.MailboxID)
		if err != nil {
			return "", err
		}
		hint = mb.Email
	}
	in.Options.Password, in.Options.Aliases = nil, nil
	opts, _ := json.Marshal(in.Options)
	state, verifier := randomToken(24), randomToken(48)
	if _, err := s.DB.Exec(ctx, `DELETE FROM oauth_states WHERE created_at < now() - make_interval(secs => $1)`, oauthStateTTL.Seconds()); err != nil {
		return "", err
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO oauth_states (state, provider, mailbox_id, user_id, verifier, options) VALUES ($1,$2,nullif($3::bigint, 0),$4,$5,$6)`,
		state, in.Provider, in.MailboxID, access.User(ctx), verifier, opts); err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(verifier))
	q := url.Values{
		"client_id": {app.clientID}, "redirect_uri": {s.RedirectURI()}, "response_type": {"code"}, "scope": {p.scope},
		"state": {state}, "code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])}, "code_challenge_method": {"S256"},
	}
	if in.Provider == "google" {
		// offline + consent: Google only hands out a refresh token this way.
		q.Set("access_type", "offline")
		q.Set("prompt", "consent")
	} else {
		q.Set("prompt", "select_account")
	}
	if hint != "" {
		q.Set("login_hint", hint)
	}
	return app.endpoint(p.authURL) + "?" + q.Encode(), nil
}

type tokenResponse struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int    `json:"expires_in"`
	IDToken      string `json:"id_token"`
	Error        string `json:"error"`
	Description  string `json:"error_description"`
}

func (s *Service) httpClient() *http.Client {
	if s.OAuthHTTP != nil {
		return s.OAuthHTTP
	}
	return &http.Client{Timeout: 20 * time.Second}
}

var errOAuthRevoked = errors.New("revoked")

func (s *Service) tokenRequest(ctx context.Context, provider string, app *oauthApp, form url.Values) (*tokenResponse, error) {
	form.Set("client_id", app.clientID)
	form.Set("client_secret", app.secret)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, app.endpoint(oauthProviders[provider].tokenURL), strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	res, err := s.httpClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("could not reach %s: %w", oauthLabel[provider], err)
	}
	defer res.Body.Close()
	var tr tokenResponse
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err := json.Unmarshal(body, &tr); err != nil {
		return nil, fmt.Errorf("%s answered %s", oauthLabel[provider], res.Status)
	}
	if tr.Error != "" || res.StatusCode != http.StatusOK || tr.AccessToken == "" {
		msg := tr.Error
		if tr.Description != "" {
			// Microsoft puts a trace after the first line.
			msg += ": " + strings.SplitN(tr.Description, "\r\n", 2)[0]
		}
		if tr.Error == "invalid_grant" {
			return nil, fmt.Errorf("%w: %s", errOAuthRevoked, msg)
		}
		if msg == "" {
			msg = res.Status
		}
		return nil, fmt.Errorf("%s refused: %s", oauthLabel[provider], msg)
	}
	return &tr, nil
}

// idClaims reads the account from the ID token. It came straight from the
// token endpoint over TLS, so its signature need not be checked (OpenID
// Connect Core 3.1.3.7).
func idClaims(tok string) (email, name string) {
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		return "", ""
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return "", ""
	}
	var c struct{ Email, Name, PreferredUsername, UPN string }
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return "", ""
	}
	str := func(k string) string { v, _ := m[k].(string); return v }
	c.Email, c.Name, c.PreferredUsername, c.UPN = str("email"), str("name"), str("preferred_username"), str("upn")
	for _, e := range []string{c.Email, c.PreferredUsername, c.UPN} {
		if strings.Contains(e, "@") {
			return strings.ToLower(strings.TrimSpace(e)), c.Name
		}
	}
	return "", c.Name
}

// FinishOAuth trades the code from the provider for tokens and connects the
// mailbox (or signs an existing one in again).
func (s *Service) FinishOAuth(ctx context.Context, state, code string) (*Mailbox, error) {
	var provider, verifier string
	var mailboxID *int64
	var userID int64
	var opts []byte
	var fresh bool
	err := s.DB.QueryRow(ctx, `DELETE FROM oauth_states WHERE state=$1 RETURNING provider, mailbox_id, user_id, verifier, options,
		created_at > now() - make_interval(secs => $2)`, state, oauthStateTTL.Seconds()).
		Scan(&provider, &mailboxID, &userID, &verifier, &opts, &fresh)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (userID != access.User(ctx) || !fresh)) {
		return nil, badRequest("This sign-in link has expired or was already used. Start again from the mailbox page.")
	}
	if err != nil {
		return nil, err
	}
	if code == "" {
		return nil, badRequest("No sign-in code came back. Start again from the mailbox page.")
	}
	p := oauthProviders[provider]
	app, err := s.oauthApp(ctx, provider)
	if err != nil {
		return nil, err
	}
	tr, err := s.tokenRequest(ctx, provider, app, url.Values{"grant_type": {"authorization_code"}, "code": {code},
		"redirect_uri": {s.RedirectURI()}, "code_verifier": {verifier}})
	if err != nil {
		return nil, badRequest(fmt.Sprintf("Signing in failed: %v", err))
	}
	if tr.RefreshToken == "" {
		return nil, badRequest(fmt.Sprintf("%s did not allow offline access, so workdesk could not stay signed in. Remove workdesk from the account's third-party access and try again.", oauthLabel[provider]))
	}
	email, name := idClaims(tr.IDToken)
	if email == "" {
		return nil, badRequest(fmt.Sprintf("%s did not say which address signed in. Check that the app may read the email address (scope “email”).", oauthLabel[provider]))
	}
	enc, err := s.Box.Seal([]byte(tr.RefreshToken), passwordAAD(email))
	if err != nil {
		return nil, err
	}

	var mb *Mailbox
	if mailboxID != nil {
		cur, err := s.Mailbox(ctx, *mailboxID)
		if err != nil {
			return nil, err
		}
		if !strings.EqualFold(cur.Email, email) {
			return nil, badRequest(fmt.Sprintf("You signed in as %s, but this mailbox is %s. Sign in with that account.", email, cur.Email))
		}
		if _, err := s.DB.Exec(ctx, `UPDATE mailboxes SET auth_method=$2, password_enc=$3, username=$4, imap_host=$5, imap_port=$6,
			smtp_host=$7, smtp_port=$8, last_error='' WHERE id=$1`, cur.ID, provider, enc, email, p.imapHost, p.imapPort, p.smtpHost, p.smtpPort); err != nil {
			return nil, err
		}
		s.tokens.drop(cur.ID)
		_ = activity.Record(ctx, s.DB, "mailbox", cur.ID, "signed_in", map[string]any{"provider": provider, "was": cur.AuthMethod})
		if mb, err = s.Mailbox(ctx, cur.ID); err != nil {
			return nil, err
		}
	} else {
		var in MailboxInput
		_ = json.Unmarshal(opts, &in)
		var exists bool
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM mailboxes WHERE lower(email)=$1) OR EXISTS (SELECT 1 FROM mailbox_aliases WHERE lower(email)=$1)`, email).Scan(&exists); err != nil {
			return nil, err
		}
		if exists {
			return nil, httpx.NewError(http.StatusConflict, "conflict", fmt.Sprintf("%s is already connected (as a mailbox or an alias).", email))
		}
		in.Email, in.Username, in.Password, in.Aliases = email, email, nil, nil
		in.IMAPHost, in.IMAPPort, in.SMTPHost, in.SMTPPort = p.imapHost, p.imapPort, p.smtpHost, p.smtpPort
		if strings.TrimSpace(in.DisplayName) == "" {
			in.DisplayName = name
		}
		if err := in.normalise(); err != nil {
			return nil, badRequest(err.Error())
		}
		if mb, err = s.insertMailbox(ctx, in, enc, provider); err != nil {
			return nil, err
		}
	}
	// The access token that came with it saves a refresh on the first sync.
	s.tokens.put(mb.ID, tr.AccessToken, s.now().Add(time.Duration(tr.ExpiresIn)*time.Second))
	return mb, nil
}

// accessToken returns a current access token, renewing it when it is about
// to expire. A refresh token the provider no longer accepts is reported in
// words the admin can act on.
func (s *Service) accessToken(ctx context.Context, m *Mailbox, refresh string) (string, error) {
	if tok, ok := s.tokens.get(m.ID, s.now()); ok {
		return tok, nil
	}
	app, err := s.oauthApp(ctx, m.AuthMethod)
	if err != nil {
		return "", err
	}
	form := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}}
	if m.AuthMethod == "microsoft" {
		form.Set("scope", oauthProviders["microsoft"].scope)
	}
	tr, err := s.tokenRequest(ctx, m.AuthMethod, app, form)
	if errors.Is(err, errOAuthRevoked) {
		return "", fmt.Errorf("the %s sign-in for this mailbox expired or was revoked; sign in again on its settings page (%v)", oauthLabel[m.AuthMethod], err)
	}
	if err != nil {
		return "", err
	}
	// Microsoft hands out a new refresh token each time; keep the latest.
	if tr.RefreshToken != "" && tr.RefreshToken != refresh {
		if enc, err := s.Box.Seal([]byte(tr.RefreshToken), passwordAAD(m.Email)); err == nil {
			if _, err := s.DB.Exec(context.WithoutCancel(ctx), `UPDATE mailboxes SET password_enc=$2 WHERE id=$1 AND auth_method=$3`, m.ID, enc, m.AuthMethod); err == nil {
				m.passwordEnc = enc
			}
		}
	}
	s.tokens.put(m.ID, tr.AccessToken, s.now().Add(time.Duration(tr.ExpiresIn)*time.Second))
	return tr.AccessToken, nil
}

// tokenCache keeps access tokens in memory by mailbox.
type tokenCache struct {
	mu sync.Mutex
	m  map[int64]cachedToken
}

type cachedToken struct {
	token string
	until time.Time
}

func (c *tokenCache) get(id int64, now time.Time) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	t, ok := c.m[id]
	// Renewed a couple of minutes early so a long sync never runs out.
	if !ok || now.Add(2*time.Minute).After(t.until) {
		return "", false
	}
	return t.token, true
}

func (c *tokenCache) put(id int64, tok string, until time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil {
		c.m = map[int64]cachedToken{}
	}
	c.m[id] = cachedToken{tok, until}
}

func (c *tokenCache) drop(id int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.m, id)
}

func (c *tokenCache) clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.m = nil
}

// ---- HTTP ----

func (h *Handler) listOAuthApps(w http.ResponseWriter, r *http.Request) {
	apps, err := h.Svc.OAuthApps(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": apps, "redirect_uri": h.Svc.RedirectURI()})
}

func (h *Handler) saveOAuthApp(w http.ResponseWriter, r *http.Request) {
	var in OAuthAppInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.SaveOAuthApp(r.Context(), r.PathValue("provider"), in); err != nil {
		fail(w, r, err)
		return
	}
	h.listOAuthApps(w, r)
}

func (h *Handler) deleteOAuthApp(w http.ResponseWriter, r *http.Request) {
	if err := h.Svc.DeleteOAuthApp(r.Context(), r.PathValue("provider")); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) startOAuth(w http.ResponseWriter, r *http.Request) {
	var in OAuthStart
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	u, err := h.Svc.StartOAuth(r.Context(), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"url": u})
}

func (h *Handler) finishOAuth(w http.ResponseWriter, r *http.Request) {
	var in struct{ State, Code string }
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	mb, err := h.Svc.FinishOAuth(r.Context(), in.State, in.Code)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, mb)
}
