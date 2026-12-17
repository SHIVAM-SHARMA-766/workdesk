package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Ticket groups sort tickets inside a project: "GitHub", "Security", "Acme".

type Group struct {
	ID          int64  `json:"id"`
	ProjectID   int64  `json:"project_id"`
	Name        string `json:"name"`
	Color       string `json:"color"`
	Description string `json:"description"`
	Position    int    `json:"position"`
	AutoResolve *int   `json:"auto_resolve_days"` // nil = never
	Open        int    `json:"open"`              // new + open tickets
	Total       int    `json:"total"`             // all but spam
}

type GroupInput struct {
	ProjectID   int64   `json:"project_id"`
	Name        *string `json:"name"`
	Color       *string `json:"color"`
	Description *string `json:"description"`
	Position    *int    `json:"position"`
	// Policies: a negative value clears the setting.
	AutoResolve *int `json:"auto_resolve_days"`
}

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

const groupCols = `g.id, g.project_id, g.name, g.color, g.description, g.position, g.auto_resolve_days,
	(SELECT count(*) FROM tickets t WHERE t.group_id = g.id AND t.status IN ('new','open') AND t.deleted_at IS NULL)::int,
	(SELECT count(*) FROM tickets t WHERE t.group_id = g.id AND t.status <> 'spam' AND t.deleted_at IS NULL)::int`

func scanGroup(row pgx.Row) (Group, error) {
	var g Group
	err := row.Scan(&g.ID, &g.ProjectID, &g.Name, &g.Color, &g.Description, &g.Position, &g.AutoResolve, &g.Open, &g.Total)
	return g, err
}

func (s *Service) Groups(ctx context.Context, projectID int64) ([]Group, error) {
	q := `SELECT ` + groupCols + ` FROM ticket_groups g WHERE ($1::bigint[] IS NULL OR g.project_id = ANY($1))`
	args := []any{scopeArg(ctx)}
	if projectID > 0 {
		q += ` AND g.project_id = $2`
		args = append(args, projectID)
	}
	rows, err := s.DB.Query(ctx, q+` ORDER BY g.project_id, g.position, lower(g.name)`, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Group, error) { return scanGroup(r) })
	if out == nil {
		out = []Group{}
	}
	return out, err
}

func (in *GroupInput) check() error {
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if n == "" || len([]rune(n)) > 60 {
			return badRequest("Group name must be 1–60 characters.")
		}
		in.Name = &n
	}
	if in.Color != nil && !hexColor.MatchString(*in.Color) {
		return badRequest("Colour must look like #64748b.")
	}
	if in.Description != nil && len([]rune(*in.Description)) > 300 {
		return badRequest("Description is limited to 300 characters.")
	}

	if in.AutoResolve != nil && (*in.AutoResolve == 0 || *in.AutoResolve > 365) {
		return badRequest("Auto-resolve takes 1–365 days.")
	}
	return nil
}

func groupErr(err error) error {
	if err != nil && strings.Contains(err.Error(), "ticket_groups_name_key") {
		return httpx.NewError(http.StatusConflict, "conflict", "This client already has a group with that name.")
	}
	return err
}

func (s *Service) CreateGroup(ctx context.Context, in GroupInput) (Group, error) {
	if in.Name == nil {
		return Group{}, badRequest("Group name is required.")
	}
	if err := in.check(); err != nil {
		return Group{}, err
	}
	color, desc := "#64748b", ""
	if in.Color != nil {
		color = *in.Color
	}
	if in.Description != nil {
		desc = *in.Description
	}
	var id int64
	err := s.DB.QueryRow(ctx, `INSERT INTO ticket_groups (project_id, name, color, description, position, auto_resolve_days)
		SELECT p.id, $2, $3, $4, coalesce((SELECT max(position) + 1 FROM ticket_groups WHERE project_id = p.id), 0), CASE WHEN $5::int > 0 THEN $5 END
		FROM ticket_projects p WHERE p.id = $1 RETURNING id`, in.ProjectID, *in.Name, color, desc, in.AutoResolve).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return Group{}, badRequest("That client does not exist.")
	}
	if err != nil {
		return Group{}, groupErr(err)
	}
	_ = activity.Record(ctx, s.DB, "ticket_group", id, "created", map[string]any{"name": *in.Name, "project_id": in.ProjectID})
	return scanGroup(s.DB.QueryRow(ctx, `SELECT `+groupCols+` FROM ticket_groups g WHERE g.id=$1`, id))
}

func (s *Service) UpdateGroup(ctx context.Context, id int64, in GroupInput) (Group, error) {
	if err := in.check(); err != nil {
		return Group{}, err
	}
	tag, err := s.DB.Exec(ctx, `UPDATE ticket_groups SET name=coalesce($2,name), color=coalesce($3,color),
		description=coalesce($4,description), position=coalesce($5,position),
		auto_resolve_days = CASE WHEN $6::int IS NULL THEN auto_resolve_days WHEN $6 < 0 THEN NULL ELSE $6 END
		WHERE id=$1`, id, in.Name, in.Color, in.Description, in.Position, in.AutoResolve)
	if err != nil {
		return Group{}, groupErr(err)
	}
	if tag.RowsAffected() == 0 {
		return Group{}, pgx.ErrNoRows
	}
	g, err := scanGroup(s.DB.QueryRow(ctx, `SELECT `+groupCols+` FROM ticket_groups g WHERE g.id=$1`, id))
	if err == nil {
		// Reordering alone is not worth a line in the audit log.
		if ch := changedKeys(map[string]bool{"name": in.Name != nil, "color": in.Color != nil, "description": in.Description != nil, "auto_resolve_days": in.AutoResolve != nil}); len(ch) > 0 {
			_ = activity.Record(ctx, s.DB, "ticket_group", id, "updated", map[string]any{"name": g.Name, "changed": ch})
		}
	}
	return g, err
}

// DeleteGroup removes a group; its tickets stay in the project, ungrouped.
// Rules that pointed at it are left alone (their action becomes a no-op).
func (s *Service) DeleteGroup(ctx context.Context, id int64) error {
	var name string
	if err := s.DB.QueryRow(ctx, `DELETE FROM ticket_groups WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
		return err
	}
	_ = activity.Record(ctx, s.DB, "ticket_group", id, "deleted", map[string]any{"name": name})
	return nil
}

// changedKeys lists the set keys of a patch, sorted, for the audit log.
func changedKeys(set map[string]bool) []string {
	var out []string
	for k, ok := range set {
		if ok {
			out = append(out, k)
		}
	}
	slices.Sort(out)
	return out
}

// ProjectCount is one row of the ticket sidebar: open tickets per project,
// with the ungrouped ones counted separately.
type ProjectCount struct {
	ProjectID int64  `json:"project_id"`
	Key       string `json:"key"`
	Name      string `json:"name"`
	Color     string `json:"color"`
	Open      int    `json:"open"`
	Ungrouped int    `json:"ungrouped"`
	Mailboxes int    `json:"mailboxes"`
}

func (s *Service) ProjectCounts(ctx context.Context) ([]ProjectCount, error) {
	return s.projectCounts(ctx, false)
}

// projectCounts lists the live clients, or the archived ones.
func (s *Service) projectCounts(ctx context.Context, archived bool) ([]ProjectCount, error) {
	rows, err := s.DB.Query(ctx, `SELECT p.id, p.key, p.name, p.color,
		(SELECT count(*) FROM tickets t WHERE t.project_id = p.id AND t.status IN ('new','open') AND t.deleted_at IS NULL)::int,
		(SELECT count(*) FROM tickets t WHERE t.project_id = p.id AND t.group_id IS NULL AND t.status IN ('new','open') AND t.deleted_at IS NULL)::int,
		(SELECT count(*) FROM mailboxes m WHERE m.project_id = p.id)::int
		FROM ticket_projects p WHERE p.archived = $2 AND ($1::bigint[] IS NULL OR p.id = ANY($1)) ORDER BY lower(p.name)`, scopeArg(ctx), archived)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[ProjectCount])
	if out == nil {
		out = []ProjectCount{}
	}
	return out, err
}

// BulkInput applies one change to many tickets at once (Freshdesk's bulk bar).
type BulkInput struct {
	IDs       []int64     `json:"ids"`
	Patch     TicketPatch `json:"patch"`
	AddTag    int64       `json:"add_tag"`
	RemoveTag int64       `json:"remove_tag"`
}

// BulkResult: how many changed, and tickets left alone because required
// fields are empty (when resolving or closing).
type BulkResult struct {
	Updated     int     `json:"updated"`
	NeedsFields []int64 `json:"needs_fields"`
}

func (s *Service) Bulk(ctx context.Context, in BulkInput) (int, error) {
	r, err := s.BulkUpdate(ctx, in)
	return r.Updated, err
}

func (s *Service) BulkUpdate(ctx context.Context, in BulkInput) (BulkResult, error) {
	res := BulkResult{NeedsFields: []int64{}}
	n, err := s.bulk(ctx, in, &res)
	res.Updated = n
	return res, err
}

func (s *Service) bulk(ctx context.Context, in BulkInput, res *BulkResult) (int, error) {
	if len(in.IDs) == 0 || len(in.IDs) > 500 {
		return 0, badRequest("Pick 1–500 tickets.")
	}
	n := 0
	for _, id := range in.IDs {
		if ids, limited := access.LimitFor(ctx, access.Tickets); limited {
			var pid *int64
			if err := s.DB.QueryRow(ctx, `SELECT project_id FROM tickets WHERE id=$1`, id).Scan(&pid); err != nil || pid == nil || !slices.Contains(ids, *pid) {
				continue // not theirs (or gone): skip quietly
			}
		}
		if _, err := s.UpdateTicket(ctx, id, in.Patch); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				continue // deleted meanwhile
			}
			if errors.As(err, new(*ErrRequiredFields)) {
				res.NeedsFields = append(res.NeedsFields, id)
				continue
			}
			if _, merged := isMerged(err); merged {
				continue // merged into another ticket: nothing to change
			}
			if errors.Is(err, ErrTrashed) {
				continue // in Trash: restore it first
			}
			if errors.Is(err, ErrArchived) {
				continue // archived: unarchive it first
			}
			return n, fmt.Errorf("ticket %d: %w", id, err)
		}
		if in.AddTag > 0 {
			if err := s.SetTag(ctx, id, in.AddTag, true); err != nil {
				return n, err
			}
		}
		if in.RemoveTag > 0 {
			if err := s.SetTag(ctx, id, in.RemoveTag, false); err != nil {
				return n, err
			}
		}
		n++
	}
	return n, nil
}

// --- HTTP ---

func (h *Handler) listGroups(w http.ResponseWriter, r *http.Request) {
	pid, _ := strconv.ParseInt(r.URL.Query().Get("project"), 10, 64)
	gs, err := h.Svc.Groups(r.Context(), pid)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": gs})
}

func (h *Handler) createGroup(w http.ResponseWriter, r *http.Request) {
	var in GroupInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	g, err := h.Svc.CreateGroup(r.Context(), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, g)
}

func (h *Handler) updateGroup(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in GroupInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	g, err := h.Svc.UpdateGroup(r.Context(), id, in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, g)
}

func (h *Handler) deleteGroup(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err == nil {
		err = h.Svc.DeleteGroup(r.Context(), id)
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) projectCounts(w http.ResponseWriter, r *http.Request) {
	c, err := h.Svc.projectCounts(r.Context(), r.URL.Query().Get("archived") == "1")
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": c})
}

func (h *Handler) bulk(w http.ResponseWriter, r *http.Request) {
	var in BulkInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	res, err := h.Svc.BulkUpdate(r.Context(), in)
	if err != nil {
		if errors.Is(err, ErrInvalidPatch) {
			err = badRequest(err.Error())
		}
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

// --- Ticket projects (separate from board projects) ---

type ProjectInput struct {
	Key         *string `json:"key"`
	Name        *string `json:"name"`
	Description *string `json:"description"`
	Color       *string `json:"color"`
	Archived    *bool   `json:"archived"`
}

var projectKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,9}$`)

func (in *ProjectInput) check() error {
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if n == "" || len([]rune(n)) > 100 {
			return badRequest("Client name must be 1–100 characters.")
		}
		in.Name = &n
	}
	if in.Key != nil {
		k := strings.ToUpper(strings.TrimSpace(*in.Key))
		if !projectKeyRe.MatchString(k) {
			return badRequest("Key must be 2–10 letters or digits, starting with a letter.")
		}
		in.Key = &k
	}
	if in.Color != nil && !hexColor.MatchString(*in.Color) {
		return badRequest("Colour must look like #6366f1.")
	}
	if in.Description != nil && len([]rune(*in.Description)) > 500 {
		return badRequest("Description is limited to 500 characters.")
	}
	return nil
}

func projectErr(err error) error {
	if err != nil && strings.Contains(err.Error(), "ticket_projects_key_key") {
		return httpx.NewError(http.StatusConflict, "conflict", "That key is already used by another client.")
	}
	return err
}

func (s *Service) CreateProject(ctx context.Context, in ProjectInput) (int64, error) {
	if in.Name == nil {
		return 0, badRequest("Client name is required.")
	}
	if err := in.check(); err != nil {
		return 0, err
	}
	color, desc := "", ""
	if in.Color != nil {
		color = *in.Color
	}
	if in.Description != nil {
		desc = *in.Description
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if in.Key == nil {
			var err error
			id, err = createProject(ctx, tx, *in.Name, desc, color)
			return err
		}
		if color == "" {
			color = "#6366f1"
		}
		return tx.QueryRow(ctx, `INSERT INTO ticket_projects (key, name, description, color) VALUES ($1,$2,$3,$4) RETURNING id`,
			*in.Key, *in.Name, desc, color).Scan(&id)
	})
	if err == nil {
		_ = activity.Record(ctx, s.DB, "ticket_project", id, "created", map[string]any{"name": *in.Name})
	}
	return id, projectErr(err)
}

func (s *Service) UpdateProject(ctx context.Context, id int64, in ProjectInput) error {
	if err := in.check(); err != nil {
		return err
	}
	var name string
	err := s.DB.QueryRow(ctx, `UPDATE ticket_projects SET key=coalesce($2,key), name=coalesce($3,name), description=coalesce($4,description),
		color=coalesce($5,color), archived=coalesce($6,archived) WHERE id=$1 RETURNING name`, id, in.Key, in.Name, in.Description, in.Color, in.Archived).Scan(&name)
	if err != nil {
		return projectErr(err)
	}
	data := map[string]any{"name": name, "changed": changedKeys(map[string]bool{"key": in.Key != nil, "name": in.Name != nil, "description": in.Description != nil, "color": in.Color != nil, "archived": in.Archived != nil})}
	if in.Archived != nil {
		data["archived"] = *in.Archived
	}
	_ = activity.Record(ctx, s.DB, "ticket_project", id, "updated", data)
	return nil
}

// DeleteProject only removes an empty project; otherwise archive it.
func (s *Service) DeleteProject(ctx context.Context, id int64) error {
	var tickets, mailboxes int
	if err := s.DB.QueryRow(ctx, `SELECT (SELECT count(*) FROM tickets WHERE project_id=$1), (SELECT count(*) FROM mailboxes WHERE project_id=$1)`, id).
		Scan(&tickets, &mailboxes); err != nil {
		return err
	}
	if mailboxes > 0 {
		return badRequest("A mailbox still feeds this client. Point it at another client first.")
	}
	if tickets > 0 {
		return badRequest(fmt.Sprintf("This client has %d tickets. Move them, or archive the client instead.", tickets))
	}
	var name string
	if err := s.DB.QueryRow(ctx, `DELETE FROM ticket_projects WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
		return err
	}
	_ = activity.Record(ctx, s.DB, "ticket_project", id, "deleted", map[string]any{"name": name})
	return nil
}

func (h *Handler) createProject(w http.ResponseWriter, r *http.Request) {
	var in ProjectInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	id, err := h.Svc.CreateProject(r.Context(), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]int64{"id": id})
}

func (h *Handler) updateProject(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in ProjectInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.UpdateProject(r.Context(), id, in); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) deleteProject(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err == nil {
		err = h.Svc.DeleteProject(r.Context(), id)
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// AutoResolve closes out quiet tickets in groups that ask for it (say,
// Newsletters after 7 days), so those queues stay empty without effort.
func (s *Service) AutoResolve(ctx context.Context) (int, error) {
	rows, err := s.DB.Query(ctx, `WITH due AS (SELECT t.id, t.status, g.name, g.auto_resolve_days FROM tickets t JOIN ticket_groups g ON g.id = t.group_id
		WHERE g.auto_resolve_days IS NOT NULL AND t.status IN ('new','open','pending') AND t.deleted_at IS NULL
		  AND t.last_message_at < $1::timestamptz - make_interval(days => g.auto_resolve_days) FOR UPDATE OF t)
		UPDATE tickets t SET status='resolved', snoozed_until=NULL, updated_at=now()
		FROM due WHERE t.id = due.id
		RETURNING t.id, due.name, due.auto_resolve_days, due.status`, s.now())
	if err != nil {
		return 0, err
	}
	type hit struct {
		id     int64
		name   string
		days   int
		status string
	}
	var hits []hit
	for rows.Next() {
		var h hit
		if err := rows.Scan(&h.id, &h.name, &h.days, &h.status); err != nil {
			rows.Close()
			return 0, err
		}
		hits = append(hits, h)
	}
	rows.Close()
	for _, h := range hits {
		_ = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error { return slaTransition(ctx, tx, h.id, h.status, "resolved", s.now()) })
		_ = activity.Record(ctx, s.DB, "ticket", h.id, "auto_resolved", map[string]any{"group": h.name, "days": h.days})
	}
	return len(hits), rows.Err()
}
