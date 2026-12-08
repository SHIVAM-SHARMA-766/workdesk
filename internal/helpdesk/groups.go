package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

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
	Open        int    `json:"open"`  // new + open tickets
	Total       int    `json:"total"` // all but spam
}

type GroupInput struct {
	ProjectID   int64   `json:"project_id"`
	Name        *string `json:"name"`
	Color       *string `json:"color"`
	Description *string `json:"description"`
	Position    *int    `json:"position"`
}

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

const groupCols = `g.id, g.project_id, g.name, g.color, g.description, g.position,
	(SELECT count(*) FROM tickets t WHERE t.group_id = g.id AND t.status IN ('new','open'))::int,
	(SELECT count(*) FROM tickets t WHERE t.group_id = g.id AND t.status <> 'spam')::int`

func scanGroup(row pgx.Row) (Group, error) {
	var g Group
	err := row.Scan(&g.ID, &g.ProjectID, &g.Name, &g.Color, &g.Description, &g.Position, &g.Open, &g.Total)
	return g, err
}

func (s *Service) Groups(ctx context.Context, projectID int64) ([]Group, error) {
	q := `SELECT ` + groupCols + ` FROM ticket_groups g`
	args := []any{}
	if projectID > 0 {
		q += ` WHERE g.project_id = $1`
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
		FROM projects p WHERE p.id = $1 RETURNING id`, in.ProjectID, *in.Name, color, desc).Scan(&id)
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
		description=coalesce($4,description), position=coalesce($5,position) WHERE id=$1`, id, in.Name, in.Color, in.Description, in.Position)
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
		FROM projects p WHERE NOT p.archived ORDER BY lower(p.name)`)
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

func (s *Service) Bulk(ctx context.Context, in BulkInput) (int, error) {
	if len(in.IDs) == 0 || len(in.IDs) > 500 {
		return 0, badRequest("Pick 1–500 tickets.")
	}
	n := 0
	for _, id := range in.IDs {
		if _, err := s.UpdateTicket(ctx, id, in.Patch); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				continue // deleted meanwhile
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
	n, err := h.Svc.Bulk(r.Context(), in)
	if err != nil {
		if errors.Is(err, ErrInvalidPatch) {
			err = badRequest(err.Error())
		}
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"updated": n})
}
