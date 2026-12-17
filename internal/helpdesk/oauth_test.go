package helpdesk

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// toServer sends every request to the test server, whatever its host.
type toServer struct{ base *url.URL }

func (t toServer) RoundTrip(r *http.Request) (*http.Response, error) {
	r2 := r.Clone(r.Context())
	r2.URL.Scheme, r2.URL.Host = t.base.Scheme, t.base.Host
	r2.Header.Set("X-Original-Host", r.URL.Host)
	return http.DefaultTransport.RoundTrip(r2)
}

func idToken(claims map[string]any) string {
	b, _ := json.Marshal(claims)
	return "eyJhbGciOiJub25lIn0." + base64.RawURLEncoding.EncodeToString(b) + ".sig"
}

func TestMailboxOAuth(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_oauth")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Now().UTC().Truncate(time.Second)

	// A fake token endpoint for both providers.
	var mu sync.Mutex
	var seen []url.Values
	var hosts []string
	reply := map[string]any{}
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		mu.Lock()
		defer mu.Unlock()
		seen = append(seen, r.PostForm)
		hosts = append(hosts, r.Header.Get("X-Original-Host")+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(reply)
	}))
	defer srv.Close()
	base, _ := url.Parse(srv.URL)
	var dialed []string
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, Now: func() time.Time { return clock },
		PublicURL: "https://desk.example.io/", OAuthHTTP: &http.Client{Transport: toServer{base}}}
	svc.SMTP = func(_ context.Context, m *Mailbox, password, _ string, _ []string, _ []byte) error {
		dialed = append(dialed, m.AuthMethod+":"+password)
		return nil
	}

	var admin int64
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, role) VALUES ('owner@acme.io', 'x', 'owner') RETURNING id`).Scan(&admin); err != nil {
		t.Fatal(err)
	}
	as := access.WithUser(ctx, admin)

	// Without an app, sign-in explains where to set it up.
	if _, err := svc.StartOAuth(as, OAuthStart{Provider: "google"}); err == nil || !strings.Contains(err.Error(), "Sign-in apps") {
		t.Fatalf("no app: %v", err)
	}
	if err := svc.SaveOAuthApp(as, "google", OAuthAppInput{ClientID: "cid.apps.googleusercontent.com"}); err == nil {
		t.Fatal("saved without a secret")
	}
	if err := svc.SaveOAuthApp(as, "google", OAuthAppInput{ClientID: "cid.apps.googleusercontent.com", ClientSecret: "s3cret"}); err != nil {
		t.Fatal(err)
	}
	// Saving again without the secret keeps it.
	if err := svc.SaveOAuthApp(as, "google", OAuthAppInput{ClientID: " cid2.apps.googleusercontent.com "}); err != nil {
		t.Fatal(err)
	}
	if err := svc.SaveOAuthApp(as, "microsoft", OAuthAppInput{ClientID: "ms-id", ClientSecret: "ms", Tenant: "bad tenant!"}); err == nil {
		t.Fatal("bad tenant accepted")
	}
	apps, _ := svc.OAuthApps(as)
	if len(apps) != 2 || !apps[0].Configured || apps[0].ClientID != "cid2.apps.googleusercontent.com" || apps[1].Configured {
		t.Fatalf("apps %+v", apps)
	}
	if svc.RedirectURI() != "https://desk.example.io/settings/mailboxes/oauth/callback" {
		t.Fatal(svc.RedirectURI())
	}

	// Start: the provider's page, with PKCE and offline access.
	start := func(in OAuthStart) (state, challenge string, q url.Values) {
		t.Helper()
		u, err := svc.StartOAuth(as, in)
		if err != nil {
			t.Fatal(err)
		}
		p, _ := url.Parse(u)
		q = p.Query()
		return q.Get("state"), q.Get("code_challenge"), q
	}
	state, challenge, q := start(OAuthStart{Provider: "google", Options: MailboxInput{DisplayName: "Help Desk", ImportDays: 30}})
	if q.Get("client_id") != "cid2.apps.googleusercontent.com" || q.Get("access_type") != "offline" || q.Get("prompt") != "consent" ||
		q.Get("redirect_uri") != svc.RedirectURI() || q.Get("code_challenge_method") != "S256" || !strings.Contains(q.Get("scope"), "https://mail.google.com/") {
		t.Fatalf("auth url %v", q)
	}

	// Someone else cannot finish it; a used state cannot be reused.
	if _, err := svc.FinishOAuth(access.WithUser(ctx, admin+1), state, "code"); err == nil {
		t.Fatal("another user finished the sign-in")
	}
	if _, err := svc.FinishOAuth(as, state, "code"); err == nil || !strings.Contains(err.Error(), "expired or was already used") {
		t.Fatalf("reused state: %v", err)
	}

	// No refresh token: refused with a way out.
	state, challenge, _ = start(OAuthStart{Provider: "google", Options: MailboxInput{DisplayName: "Help Desk", ImportDays: 30}})
	reply = map[string]any{"access_token": "at0", "expires_in": 3600, "id_token": idToken(map[string]any{"email": "Help@Acme.io"})}
	if _, err := svc.FinishOAuth(as, state, "code"); err == nil || !strings.Contains(err.Error(), "offline access") {
		t.Fatalf("no refresh token: %v", err)
	}

	// Connected.
	state, challenge, _ = start(OAuthStart{Provider: "google", Options: MailboxInput{DisplayName: "Help Desk", ImportDays: 30}})
	reply = map[string]any{"access_token": "at1", "refresh_token": "rt1", "expires_in": 3600, "id_token": idToken(map[string]any{"email": "Help@Acme.io", "name": "Help"})}
	mb, err := svc.FinishOAuth(as, state, "the-code")
	if err != nil {
		t.Fatal(err)
	}
	last := seen[len(seen)-1]
	sum := sha256.Sum256([]byte(last.Get("code_verifier")))
	if last.Get("grant_type") != "authorization_code" || last.Get("code") != "the-code" || last.Get("client_secret") != "s3cret" ||
		base64.RawURLEncoding.EncodeToString(sum[:]) != challenge || hosts[len(hosts)-1] != "oauth2.googleapis.com/token" {
		t.Fatalf("token request %v %s", last, hosts[len(hosts)-1])
	}
	if mb.Email != "help@acme.io" || mb.AuthMethod != "google" || mb.DisplayName != "Help Desk" || mb.ImportDays != 30 || mb.IMAPHost != "imap.gmail.com" || mb.ProjectID == nil {
		t.Fatalf("mailbox %+v", mb)
	}
	// The access token that came with the sign-in is used first.
	if pw, err := svc.password(ctx, mb); err != nil || pw != "at1" {
		t.Fatalf("first token %q %v", pw, err)
	}
	// Connecting the same account again is refused.
	state, _, _ = start(OAuthStart{Provider: "google"})
	if _, err := svc.FinishOAuth(as, state, "c"); err == nil || !strings.Contains(err.Error(), "already connected") {
		t.Fatalf("twice: %v", err)
	}

	// Near expiry it is renewed with the refresh token.
	clock = clock.Add(59 * time.Minute)
	reply = map[string]any{"access_token": "at2", "expires_in": 3600}
	if _, err := svc.Reply(ctx, mustTicket(t, svc, mb), ReplyInput{Body: "hi"}); err != nil {
		t.Fatal(err)
	}
	if last := seen[len(seen)-1]; last.Get("grant_type") != "refresh_token" || last.Get("refresh_token") != "rt1" {
		t.Fatalf("refresh %v", last)
	}
	if dialed[len(dialed)-1] != "google:at2" {
		t.Fatalf("smtp got %v", dialed)
	}
	// Revoked: an error that says what to do, saved on the mailbox by sync.
	clock = clock.Add(2 * time.Hour)
	status, reply = http.StatusBadRequest, map[string]any{"error": "invalid_grant", "error_description": "Token has been expired or revoked."}
	if _, err := svc.password(ctx, mb); err == nil || !strings.Contains(err.Error(), "sign in again on its settings page") {
		t.Fatalf("revoked: %v", err)
	}

	// Signing in again needs the same account; it repairs the mailbox.
	status = http.StatusOK
	state, _, q = start(OAuthStart{Provider: "google", MailboxID: mb.ID})
	if q.Get("login_hint") != "help@acme.io" {
		t.Fatalf("hint %v", q)
	}
	reply = map[string]any{"access_token": "at3", "refresh_token": "rt3", "expires_in": 3600, "id_token": idToken(map[string]any{"email": "other@acme.io"})}
	if _, err := svc.FinishOAuth(as, state, "c"); err == nil || !strings.Contains(err.Error(), "but this mailbox is help@acme.io") {
		t.Fatalf("wrong account: %v", err)
	}
	pool.Exec(ctx, `UPDATE mailboxes SET last_error='login failed' WHERE id=$1`, mb.ID)
	state, _, _ = start(OAuthStart{Provider: "google", MailboxID: mb.ID})
	reply = map[string]any{"access_token": "at4", "refresh_token": "rt4", "expires_in": 3600, "id_token": idToken(map[string]any{"email": "help@acme.io"})}
	if mb, err = svc.FinishOAuth(as, state, "c"); err != nil || mb.LastError != "" {
		t.Fatalf("again: %v %v", mb, err)
	}
	if pw, _ := svc.password(ctx, mb); pw != "at4" {
		t.Fatalf("after signing in again: %q", pw)
	}
	// A password cannot be typed over an OAuth sign-in by accident...
	pw := "abcd efgh ijkl mnop"
	if _, err := svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Password: &pw}); err == nil {
		t.Fatal("password accepted on a Google mailbox")
	}
	// ...the app in use cannot be removed...
	var he *httpx.Error
	if err := svc.DeleteOAuthApp(as, "google"); !errors.As(err, &he) || he.Status != 409 {
		t.Fatalf("removed an app in use: %v", err)
	}
	// ...but switching back to an app password works.
	if mb, err = svc.UpdateMailbox(ctx, mb.ID, MailboxInput{Password: &pw, AuthMethod: "password"}); err != nil || mb.AuthMethod != "password" {
		t.Fatalf("switch back: %v %v", mb, err)
	}
	if got, _ := svc.password(ctx, mb); got != "abcdefghijklmnop" {
		t.Fatalf("app password %q", got)
	}
	if err := svc.DeleteOAuthApp(as, "google"); err != nil {
		t.Fatal(err)
	}

	// Microsoft: the tenant goes into the URLs, a rotated refresh token is kept.
	if err := svc.SaveOAuthApp(as, "microsoft", OAuthAppInput{ClientID: "ms-id", ClientSecret: "ms", Tenant: "contoso.onmicrosoft.com"}); err != nil {
		t.Fatal(err)
	}
	u, err := svc.StartOAuth(as, OAuthStart{Provider: "microsoft"})
	if err != nil || !strings.HasPrefix(u, "https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/authorize?") || !strings.Contains(u, "offline_access") {
		t.Fatalf("ms url %s %v", u, err)
	}
	p, _ := url.Parse(u)
	reply = map[string]any{"access_token": "m1", "refresh_token": "mr1", "expires_in": 3600, "id_token": idToken(map[string]any{"preferred_username": "Desk@Contoso.com"})}
	ms, err := svc.FinishOAuth(as, p.Query().Get("state"), "c")
	if err != nil || ms.Email != "desk@contoso.com" || ms.SMTPHost != "smtp.office365.com" || ms.AuthMethod != "microsoft" {
		t.Fatalf("ms mailbox %+v %v", ms, err)
	}
	clock = clock.Add(2 * time.Hour)
	reply = map[string]any{"access_token": "m2", "refresh_token": "mr2", "expires_in": 3600}
	if got, err := svc.password(ctx, ms); err != nil || got != "m2" || hosts[len(hosts)-1] != "login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token" {
		t.Fatalf("ms refresh %q %v %s", got, err, hosts[len(hosts)-1])
	}
	ms, _ = svc.Mailbox(ctx, ms.ID)
	clock = clock.Add(2 * time.Hour)
	reply = map[string]any{"access_token": "m3", "expires_in": 3600}
	svc.password(ctx, ms)
	if last := seen[len(seen)-1]; last.Get("refresh_token") != "mr2" || !strings.Contains(last.Get("scope"), "SMTP.Send") {
		t.Fatalf("rotated token not used: %v", last)
	}
}

// mustTicket makes a ticket on the mailbox to reply on.
func mustTicket(t *testing.T, svc *Service, mb *Mailbox) int64 {
	t.Helper()
	var id int64
	if err := svc.DB.QueryRow(context.Background(), `INSERT INTO tickets (mailbox_id, subject, requester_email, status) VALUES ($1, 'Hi', 'c@customer.io', 'open') RETURNING id`, mb.ID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}
