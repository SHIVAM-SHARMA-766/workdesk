package auth

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Permissions a custom role can hold. Two kinds:
//
//	work   — everyday things an agent does anyway; a role can take them away.
//	manage — settings only admins change otherwise; a role can add them.
//
// People, roles, teams, mailboxes, workspace settings, the audit log and data
// exports are not here on purpose: they stay with admins, so no role can
// raise its own access or take the workspace's data out.
const (
	PermReply          = "reply"
	PermMerge          = "merge"
	PermExport         = "export"
	PermReports        = "reports"
	PermPublish        = "publish"
	PermDeleteTickets  = "delete_tickets"
	PermDeleteTasks    = "delete_tasks"
	PermDeleteArticles = "delete_articles"
	PermDeleteContacts = "delete_contacts"

	PermTemplates = "manage_templates"
	PermScenarios = access.ManageScenarios
	PermRules     = "manage_rules"
	PermNotices   = "manage_notices"
	PermClients   = "manage_clients"
	PermFields    = "manage_fields"
	PermSLA       = "manage_sla"
	PermTags      = "manage_tags"
	PermBoards    = "manage_boards"
	PermPurge     = "purge_tickets"
)

type permDef struct {
	key    string
	module string // needs this module; "" for things shared by all of them
	manage bool
	read   bool // makes sense for read-only people too
	// whole: works on everything in the module, so it is off for someone
	// limited to some clients or boards.
	whole bool
}

var permDefs = []permDef{
	{key: PermReply, module: "tickets"},
	{key: PermMerge, module: "tickets"},
	{key: PermExport, module: "tickets", read: true},
	{key: PermReports, module: "tickets", read: true},
	{key: PermPublish, module: "kb"},
	{key: PermDeleteTickets, module: "tickets"},
	{key: PermDeleteTasks, module: "boards"},
	{key: PermDeleteArticles, module: "kb"},
	{key: PermDeleteContacts, module: "contacts"},

	{key: PermTemplates, module: "tickets", manage: true, whole: true},
	{key: PermScenarios, module: "tickets", manage: true, whole: true},
	{key: PermRules, module: "tickets", manage: true, whole: true},
	{key: PermNotices, module: "tickets", manage: true, whole: true},
	{key: PermClients, module: "tickets", manage: true, whole: true},
	{key: PermFields, module: "tickets", manage: true, whole: true},
	{key: PermSLA, module: "tickets", manage: true, whole: true},
	{key: PermTags, manage: true},
	{key: PermBoards, module: "boards", manage: true, whole: true},
	{key: PermPurge, module: "tickets", manage: true},
}

func findPerm(key string) (permDef, bool) {
	i := slices.IndexFunc(permDefs, func(d permDef) bool { return d.key == key })
	if i < 0 {
		return permDef{}, false
	}
	return permDefs[i], true
}

// Allows reports whether the person may use a permission. Without a custom
// role, agents have every work permission and no manage one, and viewers the
// read ones.
func (u User) Allows(perm string) bool {
	d, ok := findPerm(perm)
	if !ok || (d.module != "" && !u.Can(d.module)) {
		return false
	}
	if u.IsAdmin() {
		return true
	}
	if u.Role == RoleViewer && !d.read {
		return false
	}
	if _, limited := u.Scopes[d.module]; d.whole && limited {
		return false
	}
	if u.RoleID == nil {
		return !d.manage
	}
	return slices.Contains(u.RolePerms, perm)
}

// EffectivePermissions is everything Allows says yes to.
func (u User) EffectivePermissions() []string {
	out := []string{}
	for _, d := range permDefs {
		if u.Allows(d.key) {
			out = append(out, d.key)
		}
	}
	return out
}

var errNotAllowed = httpx.NewError(http.StatusForbidden, "not_allowed", "Your role does not allow this. Ask an admin if you need it.")

// manageWrites are settings an admin changes, or someone whose role has the
// permission. Reading them stays open to anyone with the module.
var manageWrites = map[string]string{
	"reply-templates": PermTemplates, "automation-rules": PermRules, "customer-notifications": PermNotices,
	"ticket-projects": PermClients, "ticket-groups": PermClients,
	"ticket-fields": PermFields, "ticket-statuses": PermFields,
	"sla-policies": PermSLA, "business-hours": PermSLA,
}

// permRoutes are single actions inside otherwise open resources. Shared
// scenarios are checked in their handler: personal ones need no permission.
var permRoutes = []struct {
	method string // "" is any write
	re     *regexp.Regexp
	perm   string
}{
	{http.MethodPost, regexp.MustCompile(`^/api/tickets(/[^/]+/(reply|forward))?$`), PermReply},
	{http.MethodPost, regexp.MustCompile(`^/api/tickets/[^/]+/merge$`), PermMerge},
	{http.MethodGet, regexp.MustCompile(`^/api/tickets/export$`), PermExport},
	{http.MethodGet, regexp.MustCompile(`^/api/reports/`), PermReports},
	{http.MethodPost, regexp.MustCompile(`^/api/tickets/trash$`), PermDeleteTickets},
	{http.MethodPost, regexp.MustCompile(`^/api/tickets/(purge|empty-trash)$`), PermPurge},
	{"", regexp.MustCompile(`^/api/kb/(pages/[^/]+/(public|shares)|shares/[^/]+)$`), PermPublish},
	{http.MethodDelete, regexp.MustCompile(`^/api/kb/(pages|spaces)/[^/]+$`), PermDeleteArticles},
	{http.MethodDelete, regexp.MustCompile(`^/api/issues/[^/]+$`), PermDeleteTasks},
	{http.MethodDelete, regexp.MustCompile(`^/api/(contacts|companies)/[^/]+$`), PermDeleteContacts},
	// Making a board and changing its settings and columns; tasks and sprints
	// stay open.
	{"", regexp.MustCompile(`^/api/(projects|projects/[^/]+|projects/[^/]+/columns|columns/[^/]+)$`), PermBoards},
}

// neededPerm is the permission a request needs, or "".
func neededPerm(method, path, seg string) string {
	write := method != http.MethodGet && method != http.MethodHead
	if write {
		if p := manageWrites[seg]; p != "" {
			return p
		}
		if seg == "tags" && method != http.MethodPost {
			return PermTags // anyone can create a tag while working
		}
	}
	for _, r := range permRoutes {
		match := r.method == method || (r.method == http.MethodGet && !write) || (r.method == "" && write)
		if match && r.re.MatchString(path) {
			return r.perm
		}
	}
	return ""
}

// signedID is a path id written "+5" or "-5": handlers would read it as a
// number, but the checks above look for plain digits.
var signedID = regexp.MustCompile(`/[+-]\d+(/|$)`)

// ---- the roles themselves ----

// RoleMember is someone who has the role.
type RoleMember struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Status string `json:"status"`
}

type CustomRole struct {
	ID          int64        `json:"id"`
	Name        string       `json:"name"`
	Description string       `json:"description"`
	Base        string       `json:"base"`
	Permissions []string     `json:"permissions"`
	UpdatedAt   time.Time    `json:"updated_at"`
	People      []RoleMember `json:"people"`
}

const roleCols = `r.id, r.name, r.description, r.base, r.permissions, r.updated_at,
	(SELECT coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', coalesce(nullif(u.name, ''), u.email), 'status', u.status)
		ORDER BY lower(coalesce(nullif(u.name, ''), u.email))), '[]') FROM users u WHERE u.role_id = r.id)`

func scanRole(row pgx.Row) (CustomRole, error) {
	var r CustomRole
	err := row.Scan(&r.ID, &r.Name, &r.Description, &r.Base, &r.Permissions, &r.UpdatedAt, &r.People)
	return r, err
}

func (s *Service) ListRoles(ctx context.Context) ([]CustomRole, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+roleCols+` FROM custom_roles r ORDER BY lower(r.name)`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (CustomRole, error) { return scanRole(r) })
	if out == nil {
		out = []CustomRole{}
	}
	return out, err
}

func (s *Service) GetRole(ctx context.Context, id int64) (CustomRole, error) {
	r, err := scanRole(s.DB.QueryRow(ctx, `SELECT `+roleCols+` FROM custom_roles r WHERE r.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return r, httpx.ErrNotFound
	}
	return r, err
}

type RoleInput struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Base        string   `json:"base"`
	Permissions []string `json:"permissions"`
}

func (in *RoleInput) validate() error {
	in.Name = strings.Join(strings.Fields(in.Name), " ")
	in.Description = strings.TrimSpace(in.Description)
	if in.Name == "" || len([]rune(in.Name)) > 40 {
		return httpx.NewError(http.StatusBadRequest, "invalid_name", "Role name must be 1–40 characters.")
	}
	if slices.Contains(Roles, strings.ToLower(in.Name)) {
		return httpx.NewError(http.StatusConflict, "name_taken", in.Name+" is a built-in role. Pick another name.")
	}
	if len([]rune(in.Description)) > 200 {
		return httpx.NewError(http.StatusBadRequest, "invalid_description", "Description is limited to 200 characters.")
	}
	if in.Base != RoleAgent && in.Base != RoleViewer {
		return httpx.NewError(http.StatusBadRequest, "invalid_base", "A role starts from Agent or Viewer.")
	}
	for _, p := range in.Permissions {
		if _, ok := findPerm(p); !ok {
			return httpx.NewError(http.StatusBadRequest, "invalid_permission", "Unknown permission "+p+".")
		}
	}
	clean := []string{}
	for _, d := range permDefs {
		if slices.Contains(in.Permissions, d.key) && (in.Base == RoleAgent || d.read) {
			clean = append(clean, d.key)
		}
	}
	in.Permissions = clean
	return nil
}

func roleSaveError(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.ConstraintName == "custom_roles_name_idx" {
		return httpx.NewError(http.StatusConflict, "name_taken", "Another role already has this name.")
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return httpx.ErrNotFound
	}
	return err
}

// SaveRole creates (id 0) or changes a role. A change reaches the people who
// have it with their next request.
func (s *Service) SaveRole(ctx context.Context, id int64, in RoleInput) (CustomRole, error) {
	if err := in.validate(); err != nil {
		return CustomRole{}, err
	}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if id == 0 {
			if err := tx.QueryRow(ctx, `INSERT INTO custom_roles (name, description, base, permissions) VALUES ($1,$2,$3,$4) RETURNING id`,
				in.Name, in.Description, in.Base, in.Permissions).Scan(&id); err != nil {
				return err
			}
			return activity.Record(ctx, tx, "role", id, "created", map[string]any{"name": in.Name, "base": in.Base, "permissions": in.Permissions})
		}
		var was RoleInput
		if err := tx.QueryRow(ctx, `SELECT name, base, permissions FROM custom_roles WHERE id=$1 FOR UPDATE`, id).
			Scan(&was.Name, &was.Base, &was.Permissions); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE custom_roles SET name=$2, description=$3, base=$4, permissions=$5, updated_at=now() WHERE id=$1`,
			id, in.Name, in.Description, in.Base, in.Permissions); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET role=$2, updated_at=now() WHERE role_id=$1 AND role <> $2`, id, in.Base); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "role", id, "updated", map[string]any{"name": in.Name,
			"from": map[string]any{"name": was.Name, "base": was.Base, "permissions": was.Permissions},
			"to":   map[string]any{"name": in.Name, "base": in.Base, "permissions": in.Permissions}})
	})
	if err != nil {
		return CustomRole{}, roleSaveError(err)
	}
	return s.GetRole(ctx, id)
}

// DeleteRole refuses while anyone has the role: they need another one first.
func (s *Service) DeleteRole(ctx context.Context, id int64) error {
	inUse := httpx.NewError(http.StatusConflict, "in_use", "People still have this role. Give them another role first.")
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var name string
		if err := tx.QueryRow(ctx, `DELETE FROM custom_roles WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "role", id, "deleted", map[string]any{"name": name})
	})
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23503" {
		return inUse
	}
	return roleSaveError(err)
}

// resolveRole turns a picked custom role into its base role.
func (s *Service) resolveRole(ctx context.Context, in *AgentInput) error {
	if in.RoleID == nil {
		return nil
	}
	err := s.DB.QueryRow(ctx, `SELECT base, name FROM custom_roles WHERE id=$1`, *in.RoleID).Scan(&in.Role, &in.roleName)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpx.NewError(http.StatusBadRequest, "invalid_role", "That role no longer exists. Reload and pick another.")
	}
	return err
}

// ---- HTTP ----

func (h *Handler) roleRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/roles", RequireAdmin(h.listRoles))
	mux.HandleFunc("POST /api/roles", RequireAdmin(h.saveRole))
	mux.HandleFunc("GET /api/roles/{id}", RequireAdmin(h.getRole))
	mux.HandleFunc("PATCH /api/roles/{id}", RequireAdmin(h.saveRole))
	mux.HandleFunc("DELETE /api/roles/{id}", RequireAdmin(h.deleteRole))
}

func (h *Handler) listRoles(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.ListRoles(r.Context())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) getRole(w http.ResponseWriter, r *http.Request) {
	id, err := agentID(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	role, err := h.Svc.GetRole(r.Context(), id)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, role)
}

func (h *Handler) saveRole(w http.ResponseWriter, r *http.Request) {
	var id int64
	status := http.StatusCreated
	if r.Method == http.MethodPatch {
		var err error
		if id, err = agentID(r); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		status = http.StatusOK
	}
	var in RoleInput
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	role, err := h.Svc.SaveRole(r.Context(), id, in)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, status, role)
}

func (h *Handler) deleteRole(w http.ResponseWriter, r *http.Request) {
	id, err := agentID(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := h.Svc.DeleteRole(r.Context(), id); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
