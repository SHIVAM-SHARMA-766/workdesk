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
	SLAHours    *int   `json:"sla_hours"`         // nil = priority default, 0 = none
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
	SLAHours    *int `json:"sla_hours"`
	AutoResolve *int `json:"auto_resolve_days"`
}

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

const groupCols = `g.id, g.project_id, g.name, g.color, g.description, g.position, g.sla_hours, g.auto_resolve_days,
	(SELECT count(*) FROM tickets t WHERE t.group_id = g.id AND t.status IN ('new','open'))::int,
	(SELECT count(*) FROM tickets t WHERE t.group_id = g.id AND t.status <> 'spam')::int`

func scanGroup(row pgx.Row) (Group, error) {
	var g Group
	err := row.Scan(&g.ID, &g.ProjectID, &g.Name, &g.Color, &g.Description, &g.Position, &g.SLAHours, &g.AutoResolve, &g.Open, &g.Total)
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
	if in.SLAHours != nil && *in.SLAHours > 2160 {
		return badRequest("Response target can be at most 90 days.")
	}
	if in.AutoResolve != nil && (*in.AutoResolve == 0 || *in.AutoResolve > 365) {
		return badRequest("Auto-resolve takes 1–365 days.")
	}
	return nil
}

func groupErr(err error) error {
	if err != nil && strings.Contains(err.Error(), "ticket_groups_name_key") {
		return httpx.NewError(http.StatusConflict, "conflict", "This project already has a group with that name.")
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
	err := s.DB.QueryRow(ctx, `INSERT INTO ticket_groups (project_id, name, color, description, position)
		SELECT p.id, $2, $3, $4, coalesce((SELECT max(position) + 1 FROM ticket_groups WHERE project_id = p.id), 0)
		FROM ticket_projects p WHERE p.id = $1 RETURNING id`, in.ProjectID, *in.Name, color, desc).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return Group{}, badRequest("That project does not exist.")
	}
	if err != nil {
		return Group{}, groupErr(err)
	}
	return scanGroup(s.DB.QueryRow(ctx, `SELECT `+groupCols+` FROM ticket_groups g WHERE g.id=$1`, id))
}

func (s *Service) UpdateGroup(ctx context.Context, id int64, in GroupInput) (Group, error) {
	if err := in.check(); err != nil {
		return Group{}, err
	}
	tag, err := s.DB.Exec(ctx, `UPDATE ticket_groups SET name=coalesce($2,name), color=coalesce($3,color),
		description=coalesce($4,description), position=coalesce($5,position),
		sla_hours = CASE WHEN $6::int IS NULL THEN sla_hours WHEN $6 < 0 THEN NULL ELSE $6 END,
		auto_resolve_days = CASE WHEN $7::int IS NULL THEN auto_resolve_days WHEN $7 < 0 THEN NULL ELSE $7 END
		WHERE id=$1`, id, in.Name, in.Color, in.Description, in.Position, in.SLAHours, in.AutoResolve)
	if err != nil {
		return Group{}, groupErr(err)
	}
	if tag.RowsAffected() == 0 {
		return Group{}, pgx.ErrNoRows
	}
	return scanGroup(s.DB.QueryRow(ctx, `SELECT `+groupCols+` FROM ticket_groups g WHERE g.id=$1`, id))
}

// DeleteGroup removes a group; its tickets stay in the project, ungrouped.
// Rules that pointed at it are left alone (their action becomes a no-op).
func (s *Service) DeleteGroup(ctx context.Context, id int64) error {
	tag, err := s.DB.Exec(ctx, `DELETE FROM ticket_groups WHERE id=$1`, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	return err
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
	rows, err := s.DB.Query(ctx, `SELECT p.id, p.key, p.name, p.color,
		(SELECT count(*) FROM tickets t WHERE t.project_id = p.id AND t.status IN ('new','open'))::int,
		(SELECT count(*) FROM tickets t WHERE t.project_id = p.id AND t.group_id IS NULL AND t.status IN ('new','open'))::int,
		(SELECT count(*) FROM mailboxes m WHERE m.project_id = p.id)::int
		FROM ticket_projects p WHERE NOT p.archived AND ($1::bigint[] IS NULL OR p.id = ANY($1)) ORDER BY lower(p.name)`, scopeArg(ctx))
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
	c, err := h.Svc.ProjectCounts(r.Context())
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
			return badRequest("Project name must be 1–100 characters.")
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
		return httpx.NewError(http.StatusConflict, "conflict", "That key is already used by another project.")
	}
	return err
}

func (s *Service) CreateProject(ctx context.Context, in ProjectInput) (int64, error) {
	if in.Name == nil {
		return 0, badRequest("Project name is required.")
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
	return id, projectErr(err)
}

func (s *Service) UpdateProject(ctx context.Context, id int64, in ProjectInput) error {
	if err := in.check(); err != nil {
		return err
	}
	tag, err := s.DB.Exec(ctx, `UPDATE ticket_projects SET key=coalesce($2,key), name=coalesce($3,name), description=coalesce($4,description),
		color=coalesce($5,color), archived=coalesce($6,archived) WHERE id=$1`, id, in.Key, in.Name, in.Description, in.Color, in.Archived)
	if err != nil {
		return projectErr(err)
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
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
		return badRequest("A mailbox still uses this project. Point it at another project first.")
	}
	if tickets > 0 {
		return badRequest(fmt.Sprintf("This project has %d tickets. Move them, or archive the project instead.", tickets))
	}
	tag, err := s.DB.Exec(ctx, `DELETE FROM ticket_projects WHERE id=$1`, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	return err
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

// applyGroupSLA lets a group's response target override the priority-based
// one. Only tickets that already have a target (live human mail) change;
// sla_hours = 0 removes the target, NULL leaves the priority default alone.
func applyGroupSLA(ctx context.Context, tx pgx.Tx, ticketID int64) error {
	_, err := tx.Exec(ctx, `UPDATE tickets t SET sla_due_at = CASE WHEN g.sla_hours = 0 THEN NULL
			ELSE coalesce(t.last_inbound_at, t.created_at) + make_interval(hours => g.sla_hours) END
		FROM ticket_groups g
		WHERE t.id = $1 AND g.id = t.group_id AND g.sla_hours IS NOT NULL AND t.sla_due_at IS NOT NULL
		  AND t.status IN ('new','open')`, ticketID)
	return err
}

// AutoResolve closes out quiet tickets in groups that ask for it (say,
// Newsletters after 7 days), so those queues stay empty without effort.
func (s *Service) AutoResolve(ctx context.Context) (int, error) {
	rows, err := s.DB.Query(ctx, `UPDATE tickets t SET status='resolved', sla_due_at=NULL, snoozed_until=NULL, updated_at=now()
		FROM ticket_groups g
		WHERE g.id = t.group_id AND g.auto_resolve_days IS NOT NULL AND t.status IN ('new','open','pending')
		  AND t.last_message_at < $1::timestamptz - make_interval(days => g.auto_resolve_days)
		RETURNING t.id, g.name, g.auto_resolve_days`, s.now())
	if err != nil {
		return 0, err
	}
	type hit struct {
		id   int64
		name string
		days int
	}
	var hits []hit
	for rows.Next() {
		var h hit
		if err := rows.Scan(&h.id, &h.name, &h.days); err != nil {
			rows.Close()
			return 0, err
		}
		hits = append(hits, h)
	}
	rows.Close()
	for _, h := range hits {
		_ = activity.Record(ctx, s.DB, "ticket", h.id, "auto_resolved", map[string]any{"group": h.name, "days": h.days})
	}
	return len(hits), rows.Err()
}
