// Package boards is the Jira/Trello-style work tracker: projects, board
// columns, issues with subtasks and checklists, sprints, and ticket -> issue.
package boards

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
)

// TicketSource is the slice of the helpdesk this module may use.
type TicketSource interface {
	TicketBrief(ctx context.Context, id int64) (*helpdesk.TicketBrief, error)
	AddTaskNote(ctx context.Context, ticketID, issueID int64, body string) error
	TicketThread(ctx context.Context, ticketIDs []int64) ([]helpdesk.Ticket, []helpdesk.ThreadItem, error)
}

type Service struct {
	DB      *pgxpool.Pool
	Tickets TicketSource
	Now     func() time.Time
	Files   *files.Store // task attachments
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// ErrInvalid marks input problems (HTTP 400); ErrConflict, state conflicts (409).
var (
	ErrInvalid  = errors.New("invalid")
	ErrConflict = errors.New("conflict")
	// ErrForbidden: allowed on the board, but not this action (e.g. editing
	// someone else's comment).
	ErrForbidden = errors.New("forbidden")
)

func forbidden(msg string) error { return fmt.Errorf("%w: %s", ErrForbidden, msg) }

func invalid(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

type Project struct {
	ID          int64     `json:"id"`
	Key         string    `json:"key"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Color       string    `json:"color"`
	Archived    bool      `json:"archived"`
	CreatedAt   time.Time `json:"created_at"`
	OpenIssues  int       `json:"open_issues"`
}

type Column struct {
	ID        int64  `json:"id"`
	ProjectID int64  `json:"project_id"`
	Name      string `json:"name"`
	Category  string `json:"category"`
	Position  int    `json:"position"`
	WIPLimit  *int   `json:"wip_limit"`
}

var (
	keyRe   = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,9}$`)
	colorRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
)

var defaultColumns = []struct {
	name, cat string
	wip       *int
}{
	{"Backlog", "todo", nil}, {"To do", "todo", nil}, {"In progress", "doing", intp(3)}, {"Review", "doing", nil}, {"Done", "done", nil},
}

func intp(i int) *int { return &i }

const projectSelect = `SELECT p.id, p.key, p.name, p.description, p.color, p.archived, p.created_at,
	(SELECT count(*) FROM issues i WHERE i.project_id = p.id AND i.completed_at IS NULL AND i.parent_id IS NULL)
	FROM projects p`

func scanProject(row pgx.Row) (Project, error) {
	var p Project
	err := row.Scan(&p.ID, &p.Key, &p.Name, &p.Description, &p.Color, &p.Archived, &p.CreatedAt, &p.OpenIssues)
	return p, err
}

func (s *Service) Projects(ctx context.Context, includeArchived bool) ([]Project, error) {
	rows, err := s.DB.Query(ctx, projectSelect+` WHERE ($1 OR NOT p.archived) AND ($2::bigint[] IS NULL OR p.id = ANY($2)) ORDER BY p.archived, lower(p.name)`, includeArchived, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Project, error) { return scanProject(r) })
}

func (s *Service) Project(ctx context.Context, id int64) (Project, error) {
	return scanProject(s.DB.QueryRow(ctx, projectSelect+` WHERE p.id=$1`, id))
}

type ProjectInput struct {
	Key         string  `json:"key"`
	Name        string  `json:"name"`
	Description *string `json:"description"`
	Color       string  `json:"color"`
	Archived    *bool   `json:"archived"`
}

func (in *ProjectInput) normalise(create bool) error {
	in.Key = strings.ToUpper(strings.TrimSpace(in.Key))
	in.Name = strings.TrimSpace(in.Name)
	if create || in.Key != "" {
		if !keyRe.MatchString(in.Key) {
			return invalid("board key must be 2–10 letters/digits starting with a letter, e.g. WD")
		}
	}
	if create || in.Name != "" {
		if in.Name == "" || len([]rune(in.Name)) > 100 {
			return invalid("board name must be 1–100 characters")
		}
	}
	if in.Color != "" && !colorRe.MatchString(in.Color) {
		return invalid("color must look like #1a2b3c")
	}
	return nil
}

// CreateProject makes a project with the default columns.
func (s *Service) CreateProject(ctx context.Context, in ProjectInput) (Project, error) {
	if err := in.normalise(true); err != nil {
		return Project{}, err
	}
	if in.Color == "" {
		in.Color = "#6366f1"
	}
	desc := ""
	if in.Description != nil {
		desc = *in.Description
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO projects (key, name, description, color) VALUES ($1,$2,$3,$4) RETURNING id`,
			in.Key, in.Name, desc, in.Color).Scan(&id); err != nil {
			if strings.Contains(err.Error(), "projects_key_key") {
				return fmt.Errorf("%w: the key %s is already used by another board", ErrConflict, in.Key)
			}
			return err
		}
		for i, c := range defaultColumns {
			if _, err := tx.Exec(ctx, `INSERT INTO board_columns (project_id, name, category, position, wip_limit) VALUES ($1,$2,$3,$4,$5)`,
				id, c.name, c.cat, i, c.wip); err != nil {
				return err
			}
		}
		return activity.Record(ctx, tx, "project", id, "created", map[string]any{"key": in.Key})
	})
	if err != nil {
		return Project{}, err
	}
	return s.Project(ctx, id)
}

// UpdateProject changes name/description/color/archived. Keys are permanent
// (they are baked into issue ids people write down).
func (s *Service) UpdateProject(ctx context.Context, id int64, in ProjectInput) (Project, error) {
	if in.Key != "" {
		return Project{}, invalid("board keys cannot be changed")
	}
	if err := in.normalise(false); err != nil {
		return Project{}, err
	}
	tag, err := s.DB.Exec(ctx, `UPDATE projects SET
		name = coalesce(nullif($2, ''), name), description = coalesce($3, description),
		color = coalesce(nullif($4, ''), color), archived = coalesce($5, archived) WHERE id=$1`,
		id, in.Name, in.Description, in.Color, in.Archived)
	if err != nil {
		return Project{}, err
	}
	if tag.RowsAffected() == 0 {
		return Project{}, pgx.ErrNoRows
	}
	p, err := s.Project(ctx, id)
	if err == nil {
		data := map[string]any{"name": p.Name}
		if in.Archived != nil {
			data["archived"] = *in.Archived
		}
		_ = activity.Record(ctx, s.DB, "project", id, "updated", data)
	}
	return p, err
}

func (s *Service) Columns(ctx context.Context, projectID int64) ([]Column, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, project_id, name, category, position, wip_limit FROM board_columns
		WHERE project_id=$1 ORDER BY position, id`, projectID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Column])
}

type ColumnInput struct {
	Name     string `json:"name"`
	Category string `json:"category"`
	Position *int   `json:"position"`
	WIPLimit *int   `json:"wip_limit"` // 0 clears
}

func (in *ColumnInput) validate(create bool) error {
	in.Name = strings.TrimSpace(in.Name)
	if create && (in.Name == "" || len([]rune(in.Name)) > 40) {
		return invalid("column name must be 1–40 characters")
	}
	if in.Category != "" && in.Category != "todo" && in.Category != "doing" && in.Category != "done" {
		return invalid("category must be todo, doing or done")
	}
	if in.WIPLimit != nil && *in.WIPLimit < 0 {
		return invalid("WIP limit must be positive")
	}
	return nil
}

func (s *Service) AddColumn(ctx context.Context, projectID int64, in ColumnInput) (Column, error) {
	if err := in.validate(true); err != nil {
		return Column{}, err
	}
	if in.Category == "" {
		in.Category = "doing"
	}
	var wip *int
	if in.WIPLimit != nil && *in.WIPLimit > 0 {
		wip = in.WIPLimit
	}
	var c Column
	err := s.DB.QueryRow(ctx, `INSERT INTO board_columns (project_id, name, category, position, wip_limit)
		SELECT $1, $2, $3, coalesce(max(position) + 1, 0), $4 FROM board_columns WHERE project_id=$1
		RETURNING id, project_id, name, category, position, wip_limit`, projectID, in.Name, in.Category, wip).
		Scan(&c.ID, &c.ProjectID, &c.Name, &c.Category, &c.Position, &c.WIPLimit)
	return c, err
}

func (s *Service) UpdateColumn(ctx context.Context, id int64, in ColumnInput) (Column, error) {
	if err := in.validate(false); err != nil {
		return Column{}, err
	}
	var c Column
	err := s.DB.QueryRow(ctx, `UPDATE board_columns SET name = coalesce(nullif($2, ''), name),
		category = coalesce(nullif($3, ''), category), position = coalesce($4, position),
		wip_limit = CASE WHEN $5::int IS NULL THEN wip_limit WHEN $5::int = 0 THEN NULL ELSE $5::int END
		WHERE id=$1 RETURNING id, project_id, name, category, position, wip_limit`, id, in.Name, in.Category, in.Position, in.WIPLimit).
		Scan(&c.ID, &c.ProjectID, &c.Name, &c.Category, &c.Position, &c.WIPLimit)
	return c, err
}

// DeleteColumn refuses while issues are in it, and keeps at least one column.
func (s *Service) DeleteColumn(ctx context.Context, id int64) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var projectID int64
		var issues, cols int
		if err := tx.QueryRow(ctx, `SELECT c.project_id, (SELECT count(*) FROM issues WHERE column_id=c.id),
			(SELECT count(*) FROM board_columns WHERE project_id=c.project_id) FROM board_columns c WHERE c.id=$1`, id).
			Scan(&projectID, &issues, &cols); err != nil {
			return err
		}
		if issues > 0 {
			return fmt.Errorf("%w: move the %d task%s out of this column first", ErrConflict, issues, map[bool]string{true: "", false: "s"}[issues == 1])
		}
		if cols <= 1 {
			return fmt.Errorf("%w: a board needs at least one column", ErrConflict)
		}
		_, err := tx.Exec(ctx, `DELETE FROM board_columns WHERE id=$1`, id)
		return err
	})
}

// --- Sprints ---

type Sprint struct {
	ID        int64      `json:"id"`
	ProjectID int64      `json:"project_id"`
	Name      string     `json:"name"`
	Goal      string     `json:"goal"`
	StartsOn  *time.Time `json:"starts_on"`
	EndsOn    *time.Time `json:"ends_on"`
	State     string     `json:"state"`
	Total     int        `json:"total"`
	Done      int        `json:"done"`
}

const sprintSelect = `SELECT s.id, s.project_id, s.name, s.goal, s.starts_on, s.ends_on, s.state,
	(SELECT count(*) FROM issues i WHERE i.sprint_id = s.id AND i.parent_id IS NULL),
	(SELECT count(*) FROM issues i WHERE i.sprint_id = s.id AND i.parent_id IS NULL AND i.completed_at IS NOT NULL)
	FROM sprints s`

func scanSprint(row pgx.Row) (Sprint, error) {
	var sp Sprint
	err := row.Scan(&sp.ID, &sp.ProjectID, &sp.Name, &sp.Goal, &sp.StartsOn, &sp.EndsOn, &sp.State, &sp.Total, &sp.Done)
	return sp, err
}

func (s *Service) Sprints(ctx context.Context, projectID int64) ([]Sprint, error) {
	rows, err := s.DB.Query(ctx, sprintSelect+` WHERE s.project_id=$1
		ORDER BY CASE s.state WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, s.starts_on NULLS LAST, s.id DESC`, projectID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Sprint, error) { return scanSprint(r) })
}

type SprintInput struct {
	Name     string  `json:"name"`
	Goal     *string `json:"goal"`
	StartsOn *string `json:"starts_on"` // YYYY-MM-DD
	EndsOn   *string `json:"ends_on"`
	State    string  `json:"state"`   // planned | active | closed
	MoveTo   *int64  `json:"move_to"` // on close: sprint for unfinished issues (nil = backlog)
}

func parseDate(p *string) (*time.Time, error) {
	if p == nil || *p == "" {
		return nil, nil
	}
	t, err := time.Parse("2006-01-02", *p)
	if err != nil {
		return nil, invalid("dates must be YYYY-MM-DD")
	}
	return &t, nil
}

func (s *Service) CreateSprint(ctx context.Context, projectID int64, in SprintInput) (Sprint, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len([]rune(in.Name)) > 100 {
		return Sprint{}, invalid("sprint name must be 1–100 characters")
	}
	start, err := parseDate(in.StartsOn)
	if err != nil {
		return Sprint{}, err
	}
	end, err := parseDate(in.EndsOn)
	if err != nil {
		return Sprint{}, err
	}
	if start != nil && end != nil && end.Before(*start) {
		return Sprint{}, invalid("sprint ends before it starts")
	}
	goal := ""
	if in.Goal != nil {
		goal = *in.Goal
	}
	var id int64
	if err := s.DB.QueryRow(ctx, `INSERT INTO sprints (project_id, name, goal, starts_on, ends_on) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
		projectID, in.Name, goal, start, end).Scan(&id); err != nil {
		return Sprint{}, err
	}
	return scanSprint(s.DB.QueryRow(ctx, sprintSelect+` WHERE s.id=$1`, id))
}

// UpdateSprint edits fields and drives state: planned -> active (one per
// project) -> closed (unfinished issues go to MoveTo or the backlog).
func (s *Service) UpdateSprint(ctx context.Context, id int64, in SprintInput) (Sprint, error) {
	start, err := parseDate(in.StartsOn)
	if err != nil {
		return Sprint{}, err
	}
	end, err := parseDate(in.EndsOn)
	if err != nil {
		return Sprint{}, err
	}
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var projectID int64
		var state string
		if err := tx.QueryRow(ctx, `SELECT project_id, state FROM sprints WHERE id=$1 FOR UPDATE`, id).Scan(&projectID, &state); err != nil {
			return err
		}
		next := state
		if in.State != "" && in.State != state {
			switch {
			case state == "planned" && in.State == "active":
				var active int
				if err := tx.QueryRow(ctx, `SELECT count(*) FROM sprints WHERE project_id=$1 AND state='active'`, projectID).Scan(&active); err != nil {
					return err
				}
				if active > 0 {
					return fmt.Errorf("%w: close the active sprint first", ErrConflict)
				}
			case state == "active" && in.State == "closed":
				if in.MoveTo != nil {
					var ok bool
					if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM sprints WHERE id=$1 AND project_id=$2 AND state='planned')`,
						*in.MoveTo, projectID).Scan(&ok); err != nil {
						return err
					}
					if !ok {
						return invalid("move_to must be a planned sprint on this board")
					}
				}
				if _, err := tx.Exec(ctx, `UPDATE issues SET sprint_id=$2, updated_at=now() WHERE sprint_id=$1 AND completed_at IS NULL`, id, in.MoveTo); err != nil {
					return err
				}
			default:
				return invalid("cannot move a sprint from %s to %s", state, in.State)
			}
			next = in.State
		}
		name := strings.TrimSpace(in.Name)
		if len([]rune(name)) > 100 {
			return invalid("sprint name too long")
		}
		if _, err := tx.Exec(ctx, `UPDATE sprints SET name=coalesce(nullif($2,''), name), goal=coalesce($3, goal),
			starts_on=coalesce($4, starts_on), ends_on=coalesce($5, ends_on), state=$6 WHERE id=$1`,
			id, name, in.Goal, start, end, next); err != nil {
			return err
		}
		if next != state {
			return activity.Record(ctx, tx, "sprint", id, "sprint_"+next, nil)
		}
		return nil
	})
	if err != nil {
		return Sprint{}, err
	}
	return scanSprint(s.DB.QueryRow(ctx, sprintSelect+` WHERE s.id=$1`, id))
}
