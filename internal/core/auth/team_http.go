package auth

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Mailer sends workspace mail (invitations, password resets) from the
// primary system mailbox chosen in Settings.
type Mailer interface {
	SendSystem(ctx context.Context, to, subject, body string) error
}

// TeamRoutes registers the agents API and the public invite/reset pages' API.
func (h *Handler) TeamRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/agents", Require(h.listAgents))
	mux.HandleFunc("POST /api/agents", RequireAdmin(h.inviteAgent))
	mux.HandleFunc("GET /api/agents/{id}", RequireAdmin(h.getAgent))
	mux.HandleFunc("PATCH /api/agents/{id}", RequireAdmin(h.updateAgent))
	mux.HandleFunc("DELETE /api/agents/{id}", RequireAdmin(h.cancelInvite))
	mux.HandleFunc("POST /api/agents/{id}/resend-invite", RequireAdmin(h.resendInvite))
	mux.HandleFunc("POST /api/agents/{id}/deactivate", RequireAdmin(h.setActive(false)))
	mux.HandleFunc("POST /api/agents/{id}/reactivate", RequireAdmin(h.setActive(true)))

	h.roleRoutes(mux)

	mux.HandleFunc("PATCH /api/auth/profile", Require(h.updateProfile))
	mux.HandleFunc("PUT /api/auth/availability", Require(h.setAvailability(false)))
	mux.HandleFunc("PUT /api/agents/{id}/availability", RequireAdmin(h.setAvailability(true)))
	// Tokens travel in the body (and in the link's #fragment), never in a
	// URL path, so they do not end up in access logs.
	h.ipRoutes(mux)
	h.tokenRoutes(mux)
	mux.HandleFunc("POST /api/auth/invite/check", h.rateLimited(h.inviteInfo))
	mux.HandleFunc("POST /api/auth/invite/accept", h.rateLimited(h.acceptInvite))
	mux.HandleFunc("POST /api/auth/forgot", h.rateLimited(h.forgot))
	mux.HandleFunc("POST /api/auth/reset/check", h.rateLimited(h.resetInfo))
	mux.HandleFunc("POST /api/auth/reset", h.rateLimited(h.reset))
}

func (h *Handler) org(ctx context.Context) string {
	if h.OrgName != nil {
		if n := strings.TrimSpace(h.OrgName(ctx)); n != "" {
			return n
		}
	}
	return "workdesk"
}

func agentID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		return 0, httpx.ErrNotFound
	}
	return id, nil
}

// Teammate is what non-admins see: enough to assign work and show names.
type Teammate struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
	Role  string `json:"role"`
}

func (h *Handler) listAgents(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.ListAgents(r.Context())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if FromContext(r.Context()).User.IsAdmin() {
		httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
		return
	}
	mates := []Teammate{}
	for _, a := range items {
		if a.Status == "active" {
			mates = append(mates, Teammate{ID: a.ID, Name: a.Name, Email: a.Email, Role: a.Role})
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": mates})
}

func (h *Handler) getAgent(w http.ResponseWriter, r *http.Request) {
	id, err := agentID(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	a, err := h.Svc.GetAgent(r.Context(), id)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, a)
}

// inviteResult tells the admin whether the email went out; the link is
// included so they can pass it on another way if mail is not set up.
type inviteResult struct {
	Agent     Agent  `json:"agent"`
	InviteURL string `json:"invite_url"`
	MailSent  bool   `json:"mail_sent"`
	MailError string `json:"mail_error,omitempty"`
}

func (h *Handler) sendInvite(ctx context.Context, by *Session, a Agent, tok string) inviteResult {
	link := h.PublicURL + "/invite#" + tok
	res := inviteResult{Agent: a, InviteURL: link}
	if by != nil && by.Token != nil {
		// Never hand a script a way in that outlives its token: email only.
		res.InviteURL = ""
	}
	if h.Mailer == nil {
		res.MailError = "No mailbox is set up to send workspace mail."
		return res
	}
	org := h.org(ctx)
	inviter := by.User.Name
	if inviter == "" {
		inviter = by.User.Email
	}
	body := fmt.Sprintf(`Hi %s,

%s has invited you to join %s on workdesk as %s.

Accept the invitation and choose your password:
%s

The link works once and expires on %s. After choosing a password you will set up two-factor sign-in with an authenticator app (Google Authenticator, 1Password, Authy or similar).

If you were not expecting this invitation, you can ignore this email.

— %s`, a.Name, inviter, org, roleWithArticle(a), link, time.Now().Add(inviteTTL).In(h.loc(ctx)).Format("Mon, 2 Jan 2006"), org)
	if err := h.Mailer.SendSystem(ctx, a.Email, fmt.Sprintf("%s invited you to %s", inviter, org), body); err != nil {
		slog.WarnContext(ctx, "invite mail failed", "user", a.ID, "err", err)
		res.MailError = "The invitation email could not be sent: " + err.Error()
		return res
	}
	res.MailSent = true
	return res
}

func roleWithArticle(a Agent) string {
	if a.RoleName != "" {
		return "“" + a.RoleName + "”"
	}
	switch a.Role {
	case RoleAdmin:
		return "an admin"
	case RoleViewer:
		return "a viewer (read-only)"
	}
	return "an agent"
}

func (h *Handler) inviteAgent(w http.ResponseWriter, r *http.Request) {
	var in AgentInput
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	by := FromContext(r.Context())
	if in.Role == RoleAdmin && by.User.Role != RoleOwner {
		httpx.Fail(w, r, httpx.NewError(http.StatusForbidden, "admin_peer", "Only the owner can invite admins."))
		return
	}
	a, tok, err := h.Svc.InviteAgent(r.Context(), by, in)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, h.sendInvite(r.Context(), by, a, tok))
}

func (h *Handler) resendInvite(w http.ResponseWriter, r *http.Request) {
	id, err := agentID(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	by := FromContext(r.Context())
	target, err := h.Svc.GetAgent(r.Context(), id)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := guardTarget(by, target); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	a, tok, err := h.Svc.ResendInvite(r.Context(), by, id)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, h.sendInvite(r.Context(), by, a, tok))
}

func (h *Handler) updateAgent(w http.ResponseWriter, r *http.Request) {
	id, err := agentID(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in AgentInput
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	a, err := h.Svc.UpdateAgent(r.Context(), FromContext(r.Context()), id, in)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, a)
}

func (h *Handler) setActive(active bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := agentID(r)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		a, err := h.Svc.SetAgentActive(r.Context(), FromContext(r.Context()), id, active)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, a)
	}
}

func (h *Handler) cancelInvite(w http.ResponseWriter, r *http.Request) {
	id, err := agentID(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := h.Svc.CancelInvite(r.Context(), FromContext(r.Context()), id); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) updateProfile(w http.ResponseWriter, r *http.Request) {
	var in ProfilePatch
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := h.Svc.UpdateProfile(r.Context(), FromContext(r.Context()), in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type tokenIn struct {
	Token string `json:"token"`
}

func (h *Handler) inviteInfo(w http.ResponseWriter, r *http.Request) {
	var in tokenIn
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	info, err := h.Svc.InviteInfo(r.Context(), in.Token)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"email": info.Email, "name": info.Name, "org": h.org(r.Context())})
}

func (h *Handler) acceptInvite(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Token    string `json:"token"`
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	tok, err := h.Svc.AcceptInvite(r.Context(), in.Token, in.Name, in.Password, r.UserAgent())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.setCookie(w, tok, pendingTTL)
	httpx.JSON(w, http.StatusOK, map[string]string{"state": "mfa_setup_required"})
}

// forgot always answers 204 after the same work, whether or not the address
// belongs to someone, so it cannot be used to find out who has an account.
func (h *Handler) forgot(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email string `json:"email"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	info, tok, ok, err := h.Svc.StartReset(r.Context(), in.Email)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if ok && h.Mailer != nil {
		org := h.org(r.Context())
		link := h.PublicURL + "/reset#" + tok
		name := info.Name
		if name == "" {
			name = "there"
		}
		body := fmt.Sprintf(`Hi %s,

Someone asked to reset the password for your %s account on workdesk (%s).

Choose a new password here:
%s

The link works once and expires in one hour. Two-factor sign-in stays on: you will still need your authenticator code.

If you did not ask for this, ignore this email — your password stays the same.

— %s`, name, org, info.Email, link, org)
		// Sent in the background so the answer takes the same time either way.
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			defer cancel()
			if err := h.Mailer.SendSystem(ctx, info.Email, "Reset your "+org+" password", body); err != nil {
				slog.Warn("reset mail failed", "err", err)
			}
		}()
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) resetInfo(w http.ResponseWriter, r *http.Request) {
	var in tokenIn
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	info, err := h.Svc.ResetInfo(r.Context(), in.Token)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"email": info.Email, "org": h.org(r.Context())})
}

func (h *Handler) reset(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Token    string `json:"token"`
		Password string `json:"password"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := h.Svc.CompleteReset(r.Context(), in.Token, in.Password); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type availabilityIn struct {
	Away  bool       `json:"away"`
	Until *time.Time `json:"until"`
	Note  string     `json:"note"`
}

// setAvailability: your own (PUT /api/auth/availability) or, for admins,
// anyone's (PUT /api/agents/{id}/availability).
func (h *Handler) setAvailability(other bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sess := FromContext(r.Context())
		id := sess.UserID
		if other {
			v, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				httpx.Fail(w, r, httpx.ErrNotFound)
				return
			}
			id = v
		}
		var in availabilityIn
		if err := httpx.Decode(w, r, &in); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		if err := h.Svc.SetAvailability(r.Context(), sess, id, in.Away, in.Until, in.Note); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// loc is the workspace's time zone (UTC when not set).
func (h *Handler) loc(ctx context.Context) *time.Location {
	if h.Location != nil {
		return h.Location(ctx)
	}
	return time.UTC
}
