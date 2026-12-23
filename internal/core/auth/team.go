package auth

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/mail"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Roles, from most to least powerful.
//
//	owner  — everything, including other admins. Exactly one; cannot be deactivated.
//	admin  — everything except changing the owner: agents, mailboxes, rules, settings.
//	agent  — works in the modules they were given; no admin settings.
//	viewer — read-only in the modules they were given.
const (
	RoleOwner  = "owner"
	RoleAdmin  = "admin"
	RoleAgent  = "agent"
	RoleViewer = "viewer"
)

var Roles = []string{RoleOwner, RoleAdmin, RoleAgent, RoleViewer}

// Modules a person can be given. Owners and admins always have all of them.
// "journal" is the personal daily log in Knowledge; it also needs the
// workspace-wide switch in Settings.
// selfWatch is the caller watching or unwatching a ticket, or saying they
// are on it (collision detection).
var selfWatch = regexp.MustCompile(`^/api/tickets/\d+/(?:watch|presence)$`)

// ownInbox is someone marking their own notifications read (the handler
// only ever touches the caller's).
var ownInbox = regexp.MustCompile(`^/api/notifications/(?:\d+/read|read-all)$`)

var AllModules = []string{"tickets", "boards", "kb", "canvas", "contacts", "journal"}

const (
	inviteTTL = 7 * 24 * time.Hour
	resetTTL  = time.Hour
	// One address gets at most one reset mail every resetGap and resetPerHour
	// an hour, from however many addresses the requests come; past that the
	// answer is the same but nothing is sent and the last link keeps working.
	resetGap     = 2 * time.Minute
	resetPerHour = 5
)

var (
	errForbidden    = httpx.NewError(http.StatusForbidden, "forbidden", "You do not have access to this.")
	errReadOnly     = httpx.NewError(http.StatusForbidden, "read_only", "Your role is read-only.")
	errAdminOnly    = httpx.NewError(http.StatusForbidden, "admin_only", "Only admins can change this.")
	errTokenInvalid = httpx.NewError(http.StatusGone, "link_invalid", "This link has expired or was already used. Ask for a new one.")
)

// IsAdmin reports whether the user can manage the workspace.
func (u User) IsAdmin() bool { return u.Role == RoleOwner || u.Role == RoleAdmin }

// Can reports whether the user may open a module.
// A module switched off for the workspace is closed to everyone.
func (u User) Can(module string) bool {
	if slices.Contains(u.Off, module) {
		return false
	}
	return u.IsAdmin() || slices.Contains(u.Modules, module)
}

// EffectiveModules is what the user can actually open.
func (u User) EffectiveModules() []string {
	out := []string{}
	for _, m := range AllModules {
		if u.Can(m) {
			out = append(out, m)
		}
	}
	return out
}

// routeModule maps an API path prefix to the module that owns it. Paths not
// listed are shared (tags, links, time, search, activity, settings, auth).
var routeModule = map[string]string{
	"tickets": "tickets", "messages": "tickets", "attachments": "tickets", "image-proxy": "tickets",
	"saved-views": "tickets", "mailboxes": "tickets", "blocked-senders": "tickets", "ticket-projects": "tickets", "ticket-groups": "tickets",
	"reply-templates": "tickets", "automation-rules": "tickets", "uploads": "tickets", "ticket-fields": "tickets", "sla-policies": "tickets", "business-hours": "tickets", "bounces": "tickets", "customer-notifications": "tickets", "scenarios": "tickets", "reports": "tickets",
	"projects": "boards", "issues": "boards", "columns": "boards", "checklist": "boards", "comments": "boards", "sprints": "boards", "issue-attachments": "boards",
	"kb": "kb", "thread": "boards",
	"drawings": "canvas", "drawing-pages": "canvas",
	"contacts": "contacts", "companies": "contacts", "interactions": "contacts", "crm": "contacts", "calendar": "contacts",
}

// adminWrites are resources only admins may change, whatever someone's role
// says (reading stays open to anyone with the module, so agents can see
// mailboxes). Settings a role can open up are in manageWrites (roles.go).
var adminWrites = map[string]bool{
	"mailboxes": true, "settings": true, "agents": true, "roles": true, "teams": true, "data-exports": true,
}

// ticketWork is any change under one ticket (replies, notes, tags, merges,
// a task or article made from it); none is allowed while it is in Trash.
// Showing that you are reading it is, and the ticket's own PATCH checks
// itself (marking it read stays allowed).
var ticketWork = regexp.MustCompile(`^/api/tickets/(\d+)/([a-z-]+)`)

var errTrashed = httpx.NewError(http.StatusConflict, "trashed", "This ticket is in Trash. Restore it to change it.")
var errArchived = httpx.NewError(http.StatusConflict, "archived", "This ticket is archived. Unarchive it to change it.")

// itemRoute finds the ticket project, board or space behind a by-id API path,
// so out-of-scope items are refused in one place for every endpoint.
type itemRoute struct {
	re     *regexp.Regexp
	module string
	// sql returns (ref id, is the journal space, journal page owner) for the captured key.
	sql string
}

var itemRoutes = []itemRoute{
	{regexp.MustCompile(`^/api/tickets/(\d+)(?:/|$)`), access.Tickets, `SELECT project_id, false, NULL::bigint FROM tickets WHERE id=$1`},
	{regexp.MustCompile(`^/api/messages/(\d+)(?:/|$)`), access.Tickets, `SELECT t.project_id, false, NULL::bigint FROM messages m JOIN tickets t ON t.id=m.ticket_id WHERE m.id=$1`},
	{regexp.MustCompile(`^/api/attachments/(\d+)(?:/|$)`), access.Tickets, `SELECT t.project_id, false, NULL::bigint FROM attachments a JOIN messages m ON m.id=a.message_id JOIN tickets t ON t.id=m.ticket_id WHERE a.id=$1`},
	{regexp.MustCompile(`^/api/projects/(\d+)(?:/|$)`), access.Boards, `SELECT id, false, NULL::bigint FROM projects WHERE id=$1`},
	{regexp.MustCompile(`^/api/issues/(\d+)(?:/|$)`), access.Boards, `SELECT project_id, false, NULL::bigint FROM issues WHERE id=$1`},
	{regexp.MustCompile(`^/api/thread/issue/(\d+)$`), access.Boards, `SELECT project_id, false, NULL::bigint FROM issues WHERE id=$1`},
	{regexp.MustCompile(`^/api/issues/by-key/([^/]+)$`), access.Boards, `SELECT id, false, NULL::bigint FROM projects WHERE upper(key) = upper(split_part($1::text, '-', 1))`},
	{regexp.MustCompile(`^/api/columns/(\d+)(?:/|$)`), access.Boards, `SELECT project_id, false, NULL::bigint FROM board_columns WHERE id=$1`},
	{regexp.MustCompile(`^/api/sprints/(\d+)(?:/|$)`), access.Boards, `SELECT project_id, false, NULL::bigint FROM sprints WHERE id=$1`},
	{regexp.MustCompile(`^/api/checklist/(\d+)(?:/|$)`), access.Boards, `SELECT i.project_id, false, NULL::bigint FROM issue_checklist c JOIN issues i ON i.id=c.issue_id WHERE c.id=$1`},
	{regexp.MustCompile(`^/api/comments/(\d+)(?:/|$)`), access.Boards, `SELECT i.project_id, false, NULL::bigint FROM issue_comments c JOIN issues i ON i.id=c.issue_id WHERE c.id=$1`},
	{regexp.MustCompile(`^/api/issue-attachments/(\d+)$`), access.Boards, `SELECT i.project_id, false, NULL::bigint FROM issue_attachments a JOIN issues i ON i.id=a.issue_id WHERE a.id=$1`},
	{regexp.MustCompile(`^/api/kb/spaces/(\d+)(?:/|$)`), access.KB, `SELECT id, kind='journal', NULL::bigint FROM spaces WHERE id=$1`},
	{regexp.MustCompile(`^/api/kb/pages/(\d+)(?:/|$)`), access.KB, `SELECT s.id, s.kind='journal', p.owner_id FROM pages p JOIN spaces s ON s.id=p.space_id WHERE p.id=$1`},
	{regexp.MustCompile(`^/api/kb/shares/(\d+)(?:/|$)`), access.KB, `SELECT s.id, s.kind='journal', p.owner_id FROM share_links l JOIN pages p ON p.id=l.page_id JOIN spaces s ON s.id=p.space_id WHERE l.id=$1`},
	{regexp.MustCompile(`^/api/kb/assets/(\d+)(?:/|$)`), access.KB, `SELECT s.id, s.kind='journal', p.owner_id FROM page_assets a JOIN pages p ON p.id=a.page_id JOIN spaces s ON s.id=p.space_id WHERE a.id=$1`},
}

// Gate enforces roles, module access and item scopes for every /api/ route
// in one place, so a new endpoint is protected by its path rather than by
// remembering to add a check. It runs after the session middleware, and
// puts the person's scope in the context for list queries.
func (h *Handler) Gate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s := FromContext(r.Context())
		if s == nil || !s.MFAPassed || !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		u := s.User
		r = r.WithContext(access.WithUser(r.Context(), u.ID))
		write := r.Method != http.MethodGet && r.Method != http.MethodHead
		if t := s.Token; t != nil {
			switch {
			case strings.HasPrefix(r.URL.Path, "/api/auth/") && r.URL.Path != "/api/auth/me":
				httpx.Fail(w, r, errTokenAuth)
				return
			case write && !t.Write:
				httpx.Fail(w, r, errReadToken)
				return
			case strings.HasPrefix(r.URL.Path, "/api/data-exports"):
				// A copy of everything stays a decision made in the browser.
				httpx.Fail(w, r, errTokenExport)
				return
			}
			r = r.WithContext(access.WithVia(r.Context(), "API token “"+t.Name+"”"))
		}
		if !u.IsAdmin() {
			r = r.WithContext(access.With(r.Context(), &access.Scope{Limits: u.Scopes, Modules: u.EffectiveModules(), Permissions: u.EffectivePermissions()}))
		} else if len(u.Off) > 0 {
			// Admins see every item, but not a module switched off for the workspace.
			r = r.WithContext(access.With(r.Context(), &access.Scope{Modules: u.EffectiveModules()}))
		}
		if signedID.MatchString(r.URL.Path) {
			httpx.Fail(w, r, httpx.ErrNotFound)
			return
		}
		seg, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/api/"), "/")
		if m, ok := routeModule[seg]; ok && !u.Can(m) {
			httpx.Fail(w, r, errForbidden)
			return
		}
		// The web clipper is an optional workspace module.
		if r.URL.Path == "/api/kb/clip" && slices.Contains(u.Off, "clipper") {
			httpx.Fail(w, r, errForbidden)
			return
		}
		// Making a board task or a knowledge article from a ticket needs that module too.
		if seg == "tickets" && ((strings.HasSuffix(r.URL.Path, "/issue") && !u.Can("boards")) || (strings.HasSuffix(r.URL.Path, "/article") && !u.Can("kb"))) {
			httpx.Fail(w, r, errForbidden)
			return
		}
		if write {
			switch {
			case seg == "auth":
				// Everyone manages their own sign-in.
			case u.Role == RoleViewer && (selfWatch.MatchString(r.URL.Path) || ownInbox.MatchString(r.URL.Path)):
				// Viewers may follow tickets they can read and show they are
				// reading one (themselves only).
			case u.Role == RoleViewer:
				httpx.Fail(w, r, errReadOnly)
				return
			case adminWrites[seg] && !u.IsAdmin():
				httpx.Fail(w, r, errAdminOnly)
				return
			}
		}
		if p := neededPerm(r.Method, r.URL.Path, seg); p != "" && !u.Allows(p) {
			if d, _ := findPerm(p); d.manage && u.RoleID == nil {
				httpx.Fail(w, r, errAdminOnly)
				return
			}
			httpx.Fail(w, r, errNotAllowed)
			return
		}
		// Admins skip scopes but not the journal: daily logs are private to everyone.
		if err := h.checkItem(r.Context(), u, r.URL.Path); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		if m := ticketWork.FindStringSubmatch(r.URL.Path); write && m != nil && m[2] != "presence" {
			var trashed, archived bool
			id, _ := strconv.ParseInt(m[1], 10, 64)
			err := h.Svc.DB.QueryRow(r.Context(), `SELECT deleted_at IS NOT NULL, archived_at IS NOT NULL FROM tickets WHERE id=$1`, id).Scan(&trashed, &archived)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				httpx.Fail(w, r, err)
				return
			}
			if trashed {
				httpx.Fail(w, r, errTrashed)
				return
			}
			if archived {
				httpx.Fail(w, r, errArchived)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// checkItem refuses a by-id path whose item lies outside the person's scope.
// Out-of-scope items answer 404, as if they did not exist.
func (h *Handler) checkItem(ctx context.Context, u User, path string) error {
	for _, rt := range itemRoutes {
		m := rt.re.FindStringSubmatch(path)
		if m == nil {
			continue
		}
		var ref, owner *int64
		var journal bool
		var key any = m[1]
		if n, err := strconv.ParseInt(m[1], 10, 64); err == nil {
			key = n
		}
		err := h.Svc.DB.QueryRow(ctx, rt.sql, key).Scan(&ref, &journal, &owner)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // the handler answers 404
		}
		if err != nil {
			return err
		}
		if journal {
			// The journal is its own module, whatever spaces are picked, and
			// each page in it is private to the person who wrote it.
			if !u.Can("journal") || (owner != nil && *owner != u.ID) {
				return httpx.ErrNotFound
			}
			return nil
		}
		ids, limited := u.Scopes[rt.module]
		if limited && (ref == nil || !slices.Contains(ids, *ref)) {
			return httpx.ErrNotFound
		}
		return nil
	}
	return nil
}

// RequireAdmin wraps handlers only admins may call (reads included).
func RequireAdmin(next http.HandlerFunc) http.HandlerFunc {
	return Require(func(w http.ResponseWriter, r *http.Request) {
		if !FromContext(r.Context()).User.IsAdmin() {
			httpx.Fail(w, r, errAdminOnly)
			return
		}
		next(w, r)
	})
}

// ---- agents ----

// Agent is a person on the team as admins see them.
type Agent struct {
	ID          int64      `json:"id"`
	Email       string     `json:"email"`
	Name        string     `json:"name"`
	Role        string     `json:"role"`
	RoleID      *int64     `json:"role_id"` // custom role; Role is then its base
	RoleName    string     `json:"role_name"`
	Modules     []string   `json:"modules"`
	Status      string     `json:"status"`
	TOTPEnabled bool       `json:"totp_enabled"`
	LastLoginAt *time.Time `json:"last_login_at"`
	InvitedBy   *string    `json:"invited_by"`
	InviteSent  *time.Time `json:"invite_sent_at"`
	InviteEnds  *time.Time `json:"invite_expires_at"`
	CreatedAt   time.Time  `json:"created_at"`
	// Scopes: modules narrowed to some items; missing means all.
	Scopes      map[string][]int64 `json:"scopes"`
	NotifyEmail bool               `json:"notify_email"`
	Away        bool               `json:"away"` // right now (an elapsed away time reads as available)
	AwayUntil   *time.Time         `json:"away_until"`
	AwayNote    string             `json:"away_note"`
}

// AwaySQL is true for a user (alias u) who is away right now.
const AwaySQL = `(u.away AND (u.away_until IS NULL OR u.away_until > now()))`

const agentCols = `u.id, u.email, u.name, u.role, u.modules, u.status, u.totp_enabled, u.last_login_at,
	(SELECT coalesce(nullif(b.name, ''), b.email) FROM users b WHERE b.id = u.invited_by),
	t.created_at, t.expires_at, u.created_at, u.scoped, u.notify_email,
	(SELECT coalesce(jsonb_object_agg(module, ids), '{}') FROM (
		SELECT module, array_agg(ref_id ORDER BY ref_id) AS ids FROM user_access WHERE user_id = u.id GROUP BY module) x),
	` + AwaySQL + `, CASE WHEN ` + AwaySQL + ` THEN u.away_until END, CASE WHEN ` + AwaySQL + ` THEN u.away_note ELSE '' END,
	u.role_id, coalesce((SELECT name FROM custom_roles WHERE id = u.role_id), '')`

const agentFrom = ` FROM users u LEFT JOIN LATERAL (
	SELECT created_at, expires_at FROM user_tokens WHERE user_id = u.id AND purpose = 'invite' AND used_at IS NULL
	ORDER BY id DESC LIMIT 1) t ON true`

func scanAgent(row pgx.Row) (Agent, error) {
	var a Agent
	var scoped []string
	var ids map[string][]int64
	err := row.Scan(&a.ID, &a.Email, &a.Name, &a.Role, &a.Modules, &a.Status, &a.TOTPEnabled, &a.LastLoginAt,
		&a.InvitedBy, &a.InviteSent, &a.InviteEnds, &a.CreatedAt, &scoped, &a.NotifyEmail, &ids, &a.Away, &a.AwayUntil, &a.AwayNote, &a.RoleID, &a.RoleName)
	if a.Modules == nil {
		a.Modules = []string{}
	}
	a.Scopes = map[string][]int64{}
	for _, m := range scoped {
		a.Scopes[m] = ids[m]
		if a.Scopes[m] == nil {
			a.Scopes[m] = []int64{}
		}
	}
	return a, err
}

func (s *Service) ListAgents(ctx context.Context) ([]Agent, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+agentCols+agentFrom+`
		ORDER BY array_position(ARRAY['owner','admin','agent','viewer'], u.role), lower(coalesce(nullif(u.name, ''), u.email))`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Agent, error) { return scanAgent(r) })
	if out == nil {
		out = []Agent{}
	}
	return out, err
}

func (s *Service) GetAgent(ctx context.Context, id int64) (Agent, error) {
	a, err := scanAgent(s.DB.QueryRow(ctx, `SELECT `+agentCols+agentFrom+` WHERE u.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return a, httpx.ErrNotFound
	}
	return a, err
}

// AgentInput is what an admin fills in on the agent form.
type AgentInput struct {
	Email string `json:"email"`
	Name  string `json:"name"`
	Role  string `json:"role"`
	// RoleID picks a custom role; Role is then taken from it.
	RoleID   *int64 `json:"role_id"`
	roleName string
	Modules  []string `json:"modules"`
	// Scopes narrows tickets/boards/kb to the listed ticket projects, boards
	// or spaces. Leave a module out to give all of it.
	Scopes map[string][]int64 `json:"scopes"`
	// NotifyEmail turns email copies of notifications on or off; nil keeps it.
	NotifyEmail *bool `json:"notify_email"`
}

// roleLabel is what the history calls the role: a custom one by its name.
func (in AgentInput) roleLabel() string { return cmp.Or(in.roleName, in.Role) }
func (a Agent) roleLabel() string       { return cmp.Or(a.RoleName, a.Role) }

func cleanModules(in []string) []string {
	out := []string{}
	for _, m := range AllModules {
		if slices.Contains(in, m) {
			out = append(out, m)
		}
	}
	return out
}

func (in *AgentInput) validate(creating bool) error {
	in.Name = strings.TrimSpace(in.Name)
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	if creating {
		if a, err := mail.ParseAddress(in.Email); err != nil || a.Address != in.Email {
			return httpx.NewError(http.StatusBadRequest, "invalid_email", "Enter a valid email address.")
		}
	}
	if in.Name == "" || len([]rune(in.Name)) > 80 {
		return httpx.NewError(http.StatusBadRequest, "invalid_name", "Name must be 1–80 characters.")
	}
	if in.Role != RoleAdmin && in.Role != RoleAgent && in.Role != RoleViewer {
		return httpx.NewError(http.StatusBadRequest, "invalid_role", "Role must be admin, agent or viewer.")
	}
	in.Modules = cleanModules(in.Modules)
	if in.Role != RoleAdmin && len(in.Modules) == 0 {
		return httpx.NewError(http.StatusBadRequest, "no_modules", "Give access to at least one module.")
	}
	clean := map[string][]int64{}
	if in.Role != RoleAdmin {
		for m, ids := range in.Scopes {
			if !slices.Contains(access.Scopable, m) {
				return httpx.NewError(http.StatusBadRequest, "invalid_scope", "Only tickets, boards and knowledge can be narrowed.")
			}
			if !slices.Contains(in.Modules, m) {
				continue // no access to the module at all
			}
			out := []int64{}
			for _, id := range ids {
				if id > 0 && !slices.Contains(out, id) {
					out = append(out, id)
				}
			}
			if len(out) == 0 {
				return httpx.NewError(http.StatusBadRequest, "empty_scope", "Pick at least one item, or give access to all of "+moduleLabel[m]+".")
			}
			slices.Sort(out)
			clean[m] = out
		}
	}
	in.Scopes = clean
	return nil
}

var moduleLabel = map[string]string{access.Tickets: "Tickets", access.Boards: "Boards", access.KB: "Knowledge"}

// scopeTable is where each narrowable module's items live.
var scopeTable = map[string]string{access.Tickets: "ticket_projects", access.Boards: "projects", access.KB: "spaces"}

// saveScopes replaces someone's narrowed access, checking every id exists.
func saveScopes(ctx context.Context, tx pgx.Tx, userID int64, scopes map[string][]int64) error {
	keys := []string{}
	for m, ids := range scopes {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM `+scopeTable[m]+` WHERE id = ANY($1)`, ids).Scan(&n); err != nil {
			return err
		}
		if n != len(ids) {
			return httpx.NewError(http.StatusBadRequest, "invalid_scope", "Some of the picked "+strings.ToLower(moduleLabel[m])+" items no longer exist. Reload and try again.")
		}
		keys = append(keys, m)
	}
	slices.Sort(keys)
	if _, err := tx.Exec(ctx, `UPDATE users SET scoped=$2 WHERE id=$1`, userID, keys); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM user_access WHERE user_id=$1`, userID); err != nil {
		return err
	}
	for m, ids := range scopes {
		if _, err := tx.Exec(ctx, `INSERT INTO user_access (user_id, module, ref_id) SELECT $1, $2, unnest($3::bigint[])`, userID, m, ids); err != nil {
			return err
		}
	}
	return nil
}

// loadScopes reads the narrowed modules for a session.
func (s *Service) loadScopes(ctx context.Context, userID int64, scoped []string) (map[string][]int64, error) {
	out := map[string][]int64{}
	for _, m := range scoped {
		out[m] = []int64{}
	}
	rows, err := s.DB.Query(ctx, `SELECT module, ref_id FROM user_access WHERE user_id=$1 ORDER BY ref_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var m string
		var id int64
		if err := rows.Scan(&m, &id); err != nil {
			return nil, err
		}
		if _, ok := out[m]; ok {
			out[m] = append(out[m], id)
		}
	}
	return out, rows.Err()
}

func newToken() (string, []byte, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", nil, err
	}
	tok := base64.RawURLEncoding.EncodeToString(raw)
	h := sha256.Sum256([]byte(tok))
	return tok, h[:], nil
}

// issueToken replaces any open token of the same purpose for the user.
func (s *Service) issueToken(ctx context.Context, tx pgx.Tx, userID, by int64, purpose string, ttl time.Duration) (string, error) {
	tok, h, err := newToken()
	if err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `UPDATE user_tokens SET used_at=now() WHERE user_id=$1 AND purpose=$2 AND used_at IS NULL`, userID, purpose); err != nil {
		return "", err
	}
	var byPtr *int64
	if by != 0 {
		byPtr = &by
	}
	_, err = tx.Exec(ctx, `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at, created_by) VALUES ($1,$2,$3,$4,$5)`,
		userID, purpose, h, s.now().Add(ttl), byPtr)
	return tok, err
}

// InviteAgent creates an invited account and returns the one-time token for
// the invitation link.
func (s *Service) InviteAgent(ctx context.Context, by *Session, in AgentInput) (Agent, string, error) {
	if err := s.resolveRole(ctx, &in); err != nil {
		return Agent{}, "", err
	}
	if err := in.validate(true); err != nil {
		return Agent{}, "", err
	}
	var id int64
	var tok string
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email, role_id)
			VALUES ($1, '', $2, coalesce((SELECT base FROM custom_roles WHERE id=$7), $3), $4, 'invited', $5, coalesce($6, true), $7) RETURNING id`,
			in.Email, in.Name, in.Role, in.Modules, by.UserID, in.NotifyEmail, in.RoleID).Scan(&id)
		if err != nil {
			if strings.Contains(err.Error(), "users_email_key") {
				return httpx.NewError(http.StatusConflict, "email_taken", "Someone with this email is already on the team.")
			}
			return err
		}
		if err := saveScopes(ctx, tx, id, in.Scopes); err != nil {
			return err
		}
		if tok, err = s.issueToken(ctx, tx, id, by.UserID, "invite", inviteTTL); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", id, "invited", map[string]any{"by": by.UserID, "role": in.roleLabel(), "modules": in.Modules, "scopes": in.Scopes})
	})
	if err != nil {
		return Agent{}, "", err
	}
	a, err := s.GetAgent(ctx, id)
	return a, tok, err
}

// ResendInvite issues a fresh invitation link (the old one stops working).
func (s *Service) ResendInvite(ctx context.Context, by *Session, id int64) (Agent, string, error) {
	var tok string
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM users WHERE id=$1 FOR UPDATE`, id).Scan(&status); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return httpx.ErrNotFound
			}
			return err
		}
		if status != "invited" {
			return httpx.NewError(http.StatusConflict, "not_invited", "This person has already joined.")
		}
		var err error
		if tok, err = s.issueToken(ctx, tx, id, by.UserID, "invite", inviteTTL); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", id, "invite_resent", map[string]any{"by": by.UserID})
	})
	if err != nil {
		return Agent{}, "", err
	}
	a, err := s.GetAgent(ctx, id)
	return a, tok, err
}

// guardTarget applies the rules every change to another person follows.
func guardTarget(by *Session, target Agent) error {
	if target.ID == by.UserID {
		return httpx.NewError(http.StatusConflict, "self", "You cannot change your own role or access. Ask another admin.")
	}
	if target.Role == RoleOwner {
		return httpx.NewError(http.StatusForbidden, "owner", "The owner’s account cannot be changed by others.")
	}
	if target.Role == RoleAdmin && by.User.Role != RoleOwner {
		return httpx.NewError(http.StatusForbidden, "admin_peer", "Only the owner can change another admin.")
	}
	return nil
}

// UpdateAgent changes someone's name, role and modules.
func (s *Service) UpdateAgent(ctx context.Context, by *Session, id int64, in AgentInput) (Agent, error) {
	target, err := s.GetAgent(ctx, id)
	if err != nil {
		return Agent{}, err
	}
	if err := guardTarget(by, target); err != nil {
		return Agent{}, err
	}
	if err := s.resolveRole(ctx, &in); err != nil {
		return Agent{}, err
	}
	if in.Scopes == nil {
		// Left out: keep their clients, boards and spaces (send {} to open everything).
		in.Scopes = target.Scopes
	}
	if err := in.validate(false); err != nil {
		return Agent{}, err
	}
	if in.Role == RoleAdmin && by.User.Role != RoleOwner {
		return Agent{}, httpx.NewError(http.StatusForbidden, "admin_peer", "Only the owner can make someone an admin.")
	}
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE users SET name=$2, role=coalesce((SELECT base FROM custom_roles WHERE id=$6), $3), modules=$4,
			notify_email=coalesce($5, notify_email), role_id=$6, updated_at=now() WHERE id=$1`,
			id, in.Name, in.Role, in.Modules, in.NotifyEmail, in.RoleID); err != nil {
			return err
		}
		if err := saveScopes(ctx, tx, id, in.Scopes); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", id, "updated", map[string]any{"by": by.UserID,
			"from": map[string]any{"role": target.roleLabel(), "modules": target.Modules, "scopes": target.Scopes},
			"to":   map[string]any{"role": in.roleLabel(), "modules": in.Modules, "scopes": in.Scopes}})
	})
	if err != nil {
		return Agent{}, err
	}
	return s.GetAgent(ctx, id)
}

// SetAgentActive deactivates (signing them out everywhere) or reactivates someone.
func (s *Service) SetAgentActive(ctx context.Context, by *Session, id int64, active bool) (Agent, error) {
	target, err := s.GetAgent(ctx, id)
	if err != nil {
		return Agent{}, err
	}
	if err := guardTarget(by, target); err != nil {
		return Agent{}, err
	}
	if target.Status == "invited" {
		return Agent{}, httpx.NewError(http.StatusConflict, "invited", "This person has not joined yet. Cancel the invitation instead.")
	}
	status, action := "deactivated", "deactivated"
	if active {
		status, action = "active", "reactivated"
	}
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE users SET status=$2, updated_at=now() WHERE id=$1`, id, status); err != nil {
			return err
		}
		if !active {
			if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, id); err != nil {
				return err
			}
		}
		return activity.Record(ctx, tx, "user", id, action, map[string]any{"by": by.UserID})
	})
	if err != nil {
		return Agent{}, err
	}
	return s.GetAgent(ctx, id)
}

// CancelInvite removes someone who was invited but never joined.
func (s *Service) CancelInvite(ctx context.Context, by *Session, id int64) error {
	target, err := s.GetAgent(ctx, id)
	if err != nil {
		return err
	}
	if target.Status != "invited" {
		return httpx.NewError(http.StatusConflict, "joined", "This person has joined; deactivate them instead.")
	}
	if err := guardTarget(by, target); err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM users WHERE id=$1 AND status='invited'`, id); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", id, "invite_cancelled", map[string]any{"by": by.UserID, "email": target.Email})
	})
}

// ---- one-time links ----

// TokenInfo describes a valid link to the page that opens it.
type TokenInfo struct {
	Email string `json:"email"`
	Name  string `json:"name"`
}

func (s *Service) lookupToken(ctx context.Context, q queryer, token, purpose string, lock bool) (int64, int64, TokenInfo, error) {
	h := sha256.Sum256([]byte(token))
	var tid, uid int64
	var info TokenInfo
	sql := `SELECT t.id, u.id, u.email, u.name FROM user_tokens t JOIN users u ON u.id=t.user_id
		WHERE t.token_hash=$1 AND t.purpose=$2 AND t.used_at IS NULL AND t.expires_at > $3`
	if lock {
		sql += ` FOR UPDATE OF t, u`
	}
	err := q.QueryRow(ctx, sql, h[:], purpose, s.now()).Scan(&tid, &uid, &info.Email, &info.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, 0, info, errTokenInvalid
	}
	return tid, uid, info, err
}

// InviteInfo is shown on the accept-invitation page.
func (s *Service) InviteInfo(ctx context.Context, token string) (TokenInfo, error) {
	_, _, info, err := s.lookupToken(ctx, s.DB, token, "invite", false)
	return info, err
}

// AcceptInvite sets the newcomer's name and password and returns a pending
// session: like any sign-in, they must set up two-factor next.
func (s *Service) AcceptInvite(ctx context.Context, token, name, password, ua string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || len([]rune(name)) > 80 {
		return "", httpx.NewError(http.StatusBadRequest, "invalid_name", "Name must be 1–80 characters.")
	}
	if err := CheckPasswordPolicy(password); err != nil {
		return "", err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return "", err
	}
	var sessTok string
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		tid, uid, _, err := s.lookupToken(ctx, tx, token, "invite", true)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET name=$2, password_hash=$3, status='active', updated_at=now() WHERE id=$1 AND status='invited'`, uid, name, hash); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE user_tokens SET used_at=now() WHERE id=$1`, tid); err != nil {
			return err
		}
		if sessTok, err = s.newSession(ctx, tx, uid, false, ua, pendingTTL); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", uid, "joined", nil)
	})
	return sessTok, err
}

// StartReset makes a reset link for an active account. It returns ok=false
// (and no error) for unknown or inactive addresses, and when the address had
// a link moments ago or too many this hour; callers must answer the same way
// either way.
func (s *Service) StartReset(ctx context.Context, email string) (TokenInfo, string, bool, error) {
	var uid int64
	var info TokenInfo
	err := s.DB.QueryRow(ctx, `SELECT id, email, name FROM users WHERE lower(email)=lower($1) AND status='active'`, strings.TrimSpace(email)).
		Scan(&uid, &info.Email, &info.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return info, "", false, nil
	}
	if err != nil {
		return info, "", false, err
	}
	var recent, hour int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FILTER (WHERE created_at > now() - make_interval(secs => $2)), count(*)
		FROM user_tokens WHERE user_id=$1 AND purpose='reset' AND created_at > now() - interval '1 hour'`,
		uid, resetGap.Seconds()).Scan(&recent, &hour); err != nil {
		return info, "", false, err
	}
	if recent > 0 || hour >= resetPerHour {
		return info, "", false, nil
	}
	var tok string
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		if tok, err = s.issueToken(ctx, tx, uid, 0, "reset", resetTTL); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", uid, "password_reset_requested", nil)
	})
	return info, tok, err == nil, err
}

// ResetInfo is shown on the choose-a-new-password page.
func (s *Service) ResetInfo(ctx context.Context, token string) (TokenInfo, error) {
	_, _, info, err := s.lookupToken(ctx, s.DB, token, "reset", false)
	return info, err
}

// CompleteReset sets a new password and signs the person out everywhere.
// Two-factor stays on: they sign in with the new password and their code.
func (s *Service) CompleteReset(ctx context.Context, token, password string) error {
	if err := CheckPasswordPolicy(password); err != nil {
		return err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		tid, uid, _, err := s.lookupToken(ctx, tx, token, "reset", true)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET password_hash=$2, failed_logins=0, locked_until=NULL, updated_at=now() WHERE id=$1`, uid, hash); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE user_tokens SET used_at=now() WHERE id=$1`, tid); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, uid); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "user", uid, "password_reset", nil)
	})
}

// SetAvailability marks someone away (until a time, or until they come back)
// or available again. People set their own; admins can set anyone's.
func (s *Service) SetAvailability(ctx context.Context, by *Session, userID int64, away bool, until *time.Time, note string) error {
	if userID != by.UserID && !by.User.IsAdmin() {
		return errAdminOnly
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > 120 {
		return httpx.NewError(http.StatusBadRequest, "invalid_availability", "Keep the note under 120 characters.")
	}
	if !away {
		until, note = nil, ""
	} else if until != nil && (!until.After(s.now()) || until.After(s.now().AddDate(0, 3, 0))) {
		return httpx.NewError(http.StatusBadRequest, "invalid_availability", "Away until must be in the next three months.")
	}
	tag, err := s.DB.Exec(ctx, `UPDATE users SET away=$2, away_until=$3, away_note=$4, updated_at=now() WHERE id=$1 AND status='active'`, userID, away, until, note)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpx.ErrNotFound
	}
	data := map[string]any{"away": away}
	if until != nil {
		data["until"] = until
	}
	if userID != by.UserID {
		data["by"] = by.UserID
	}
	return activity.Record(ctx, s.DB, "user", userID, "availability", data)
}

// ProfilePatch is what anyone may change about themselves; nil fields stay.
type ProfilePatch struct {
	Name        *string                    `json:"name"`
	NotifyEmail *bool                      `json:"notify_email"`
	NotifyPrefs map[string]map[string]bool `json:"notify_prefs"`
	Signature   *string                    `json:"signature"`
}

// MaxSignature caps a personal email signature, in characters.
const MaxSignature = 2000

// UpdateProfile lets anyone change their own name, email notifications and
// email signature; fields left nil stay as they are.
func (s *Service) UpdateProfile(ctx context.Context, sess *Session, p ProfilePatch) error {
	name, notifyEmail, prefs := p.Name, p.NotifyEmail, p.NotifyPrefs
	if p.Signature != nil {
		sig := strings.TrimSpace(strings.ReplaceAll(*p.Signature, "\r\n", "\n"))
		if len([]rune(sig)) > MaxSignature {
			return httpx.NewError(http.StatusBadRequest, "invalid_signature", "The signature is too long (2,000 characters at most).")
		}
		tag, err := s.DB.Exec(ctx, `UPDATE users SET signature=$2, updated_at=now() WHERE id=$1 AND signature <> $2`, sess.UserID, sig)
		if err != nil {
			return err
		}
		if tag.RowsAffected() > 0 {
			_ = activity.Record(ctx, s.DB, "user", sess.UserID, "signature", map[string]any{"set": sig != ""})
		}
	}
	if prefs != nil {
		// Only what differs from the workspace default is stored, so a later
		// change of the default reaches everyone who did not choose otherwise.
		err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
			events, err := notify.Load(ctx, tx)
			if err != nil {
				return err
			}
			var stored map[string]map[string]bool
			if err := tx.QueryRow(ctx, `SELECT notify_prefs FROM users WHERE id=$1 FOR UPDATE`, sess.UserID).Scan(&stored); err != nil {
				return err
			}
			next, err := notify.MergePrefs(events, stored, prefs)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `UPDATE users SET notify_prefs=$2 WHERE id=$1`, sess.UserID, next)
			return err
		})
		if err != nil {
			return err
		}
	}
	if name != nil {
		n := strings.TrimSpace(*name)
		if n == "" || len([]rune(n)) > 80 {
			return httpx.NewError(http.StatusBadRequest, "invalid_name", "Name must be 1–80 characters.")
		}
		name = &n
	}
	_, err := s.DB.Exec(ctx, `UPDATE users SET name=coalesce($2, name), notify_email=coalesce($3, notify_email), updated_at=now() WHERE id=$1`, sess.UserID, name, notifyEmail)
	if err == nil && notifyEmail != nil {
		_ = activity.Record(ctx, s.DB, "user", sess.UserID, "notify_email", map[string]any{"on": *notifyEmail})
	}
	return err
}

func httpxPolicyError(msg string) error {
	return httpx.NewError(http.StatusBadRequest, "weak_password", msg)
}

// Assignee checks that someone can be given work in a module: an active,
// non-viewer person with the module and, when narrowed, the item's ticket
// project / board (ref). It returns their display name.
func Assignee(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, userID int64, module string, ref *int64) (string, error) {
	return whoCan(ctx, q, userID, module, ref, false)
}

// CanSee is Assignee for reading: viewers count (used for @mentions).
func CanSee(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, userID int64, module string, ref *int64) (string, error) {
	return whoCan(ctx, q, userID, module, ref, true)
}

func whoCan(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, userID int64, module string, ref *int64, viewerOK bool) (string, error) {
	var name, email, role, status string
	var modules, scoped []string
	err := q.QueryRow(ctx, `SELECT name, email, role, status, modules, scoped FROM users WHERE id=$1`, userID).
		Scan(&name, &email, &role, &status, &modules, &scoped)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", httpx.NewError(http.StatusBadRequest, "invalid_assignee", "That person is not on the team.")
	}
	if err != nil {
		return "", err
	}
	if name == "" {
		name = email
	}
	u := User{Role: role, Modules: modules}
	switch {
	case status != "active":
		return "", httpx.NewError(http.StatusBadRequest, "invalid_assignee", name+" is not active.")
	case role == RoleViewer && !viewerOK:
		return "", httpx.NewError(http.StatusBadRequest, "invalid_assignee", name+" is a viewer and cannot be assigned work.")
	case !u.Can(module):
		return "", httpx.NewError(http.StatusBadRequest, "invalid_assignee", name+" does not have access to "+moduleLabel[module]+".")
	}
	if !u.IsAdmin() && slices.Contains(scoped, module) {
		var ok bool
		if ref != nil {
			if err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM user_access WHERE user_id=$1 AND module=$2 AND ref_id=$3)`, userID, module, *ref).Scan(&ok); err != nil {
				return "", err
			}
		}
		if !ok {
			return "", httpx.NewError(http.StatusBadRequest, "invalid_assignee", name+" cannot see this "+map[string]string{access.Tickets: "ticket's client", access.Boards: "board"}[module]+".")
		}
	}
	return name, nil
}
