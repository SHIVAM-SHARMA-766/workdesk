package boards

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/mention"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
)

type TagRef struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

type Issue struct {
	ID             int64      `json:"id"`
	ProjectID      int64      `json:"project_id"`
	Key            string     `json:"key"` // e.g. WD-12
	Number         int        `json:"number"`
	ParentID       *int64     `json:"parent_id"`
	Type           string     `json:"type"`
	Title          string     `json:"title"`
	Description    string     `json:"description"`
	ColumnID       int64      `json:"column_id"`
	ColumnCategory string     `json:"column_category"`
	Position       float64    `json:"position"`
	Priority       string     `json:"priority"`
	DueDate        *string    `json:"due_date"`
	EstimateHours  *float64   `json:"estimate_hours"`
	SprintID       *int64     `json:"sprint_id"`
	CompletedAt    *time.Time `json:"completed_at"`
	CreatedAt      time.Time  `json:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
	SubtaskCount   int        `json:"subtask_count"`
	SubtasksDone   int        `json:"subtasks_done"`
	ChecklistTotal int        `json:"checklist_total"`
	ChecklistDone  int        `json:"checklist_done"`
	Tags           []TagRef   `json:"tags"`
	AssigneeID     *int64     `json:"assignee_id"`
	AssigneeName   string     `json:"assignee_name"`
}

var (
	validType     = map[string]bool{"task": true, "bug": true, "story": true, "epic": true, "chore": true}
	validPriority = map[string]bool{"low": true, "normal": true, "high": true, "urgent": true}
)

const issueSelect = `SELECT i.id, i.project_id, p.key || '-' || i.number, i.number, i.parent_id, i.type, i.title, i.description,
	i.column_id, c.category, i.position, i.priority, to_char(i.due_date, 'YYYY-MM-DD'), i.estimate_hours::float8, i.sprint_id,
	i.completed_at, i.created_at, i.updated_at,
	(SELECT count(*) FROM issues st WHERE st.parent_id = i.id),
	(SELECT count(*) FROM issues st WHERE st.parent_id = i.id AND st.completed_at IS NOT NULL),
	(SELECT count(*) FROM issue_checklist ck WHERE ck.issue_id = i.id),
	(SELECT count(*) FROM issue_checklist ck WHERE ck.issue_id = i.id AND ck.done),
	coalesce((SELECT json_agg(json_build_object('id', tg.id, 'name', tg.name, 'color', tg.color) ORDER BY lower(tg.name))
	          FROM entity_tags et JOIN tags tg ON tg.id = et.tag_id WHERE et.entity_type = 'issue' AND et.entity_id = i.id), '[]'),
	i.assignee_id, coalesce(nullif(au.name, ''), au.email, '')
	FROM issues i JOIN projects p ON p.id = i.project_id JOIN board_columns c ON c.id = i.column_id
	LEFT JOIN users au ON au.id = i.assignee_id`

func scanIssue(row pgx.Row) (Issue, error) {
	var is Issue
	var tags []byte
	err := row.Scan(&is.ID, &is.ProjectID, &is.Key, &is.Number, &is.ParentID, &is.Type, &is.Title, &is.Description,
		&is.ColumnID, &is.ColumnCategory, &is.Position, &is.Priority, &is.DueDate, &is.EstimateHours, &is.SprintID,
		&is.CompletedAt, &is.CreatedAt, &is.UpdatedAt, &is.SubtaskCount, &is.SubtasksDone, &is.ChecklistTotal, &is.ChecklistDone, &tags,
		&is.AssigneeID, &is.AssigneeName)
	if err == nil {
		err = json.Unmarshal(tags, &is.Tags)
	}
	return is, err
}

func (s *Service) Issue(ctx context.Context, id int64) (Issue, error) {
	return scanIssue(s.DB.QueryRow(ctx, issueSelect+` WHERE i.id=$1`, id))
}

func collectIssues(rows pgx.Rows) ([]Issue, error) {
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Issue, error) { return scanIssue(r) })
	if items == nil {
		items = []Issue{}
	}
	return items, err
}

// --- Board ---

type BoardColumn struct {
	Column
	Count       int  `json:"count"`
	WIPExceeded bool `json:"wip_exceeded"`
}

type Board struct {
	Project Project       `json:"project"`
	Columns []BoardColumn `json:"columns"`
	Issues  []Issue       `json:"issues"`
	Sprints []Sprint      `json:"sprints"`
	Sprint  string        `json:"sprint"` // effective filter: "all" | "backlog" | sprint id
}

type BoardFilter struct {
	Sprint string // "" (active sprint if any, else all) | "all" | "backlog" | id
	Query  string
	TagID  int64
	// Assignee: "me", "none" or a person id; "" = everyone.
	Assignee string
}

// Board returns top-level issues for the Kanban view; subtasks are shown as
// counts on their parent.
func (s *Service) Board(ctx context.Context, projectID int64, f BoardFilter) (*Board, error) {
	p, err := s.Project(ctx, projectID)
	if err != nil {
		return nil, err
	}
	cols, err := s.Columns(ctx, projectID)
	if err != nil {
		return nil, err
	}
	sprints, err := s.Sprints(ctx, projectID)
	if err != nil {
		return nil, err
	}
	sprint := f.Sprint
	if sprint == "" {
		sprint = "all"
		for _, sp := range sprints {
			if sp.State == "active" {
				sprint = strconv.FormatInt(sp.ID, 10)
			}
		}
	}
	conds := []string{"i.project_id = $1", "i.parent_id IS NULL"}
	args := []any{projectID}
	arg := func(v any) string { args = append(args, v); return "$" + strconv.Itoa(len(args)) }
	switch sprint {
	case "all":
	case "backlog":
		conds = append(conds, "i.sprint_id IS NULL")
	default:
		id, err := strconv.ParseInt(sprint, 10, 64)
		if err != nil {
			return nil, invalid("bad sprint filter")
		}
		conds = append(conds, "i.sprint_id = "+arg(id))
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		p := arg(q)
		conds = append(conds, "(i.search @@ websearch_to_tsquery('simple', "+p+") OR (p.key || '-' || i.number) ILIKE "+p+")")
	}
	switch f.Assignee {
	case "":
	case "me":
		conds = append(conds, "i.assignee_id = "+arg(access.User(ctx)))
	case "none":
		conds = append(conds, "i.assignee_id IS NULL")
	default:
		n, _ := strconv.ParseInt(f.Assignee, 10, 64)
		conds = append(conds, "i.assignee_id = "+arg(n))
	}
	if f.TagID != 0 {
		conds = append(conds, "EXISTS (SELECT 1 FROM entity_tags et WHERE et.entity_type='issue' AND et.entity_id=i.id AND et.tag_id="+arg(f.TagID)+")")
	}
	rows, err := s.DB.Query(ctx, issueSelect+" WHERE "+strings.Join(conds, " AND ")+" ORDER BY c.position, i.position, i.id", args...)
	if err != nil {
		return nil, err
	}
	issues, err := collectIssues(rows)
	if err != nil {
		return nil, err
	}
	count := map[int64]int{}
	for _, is := range issues {
		count[is.ColumnID]++
	}
	b := &Board{Project: p, Issues: issues, Sprints: sprints, Sprint: sprint}
	for _, c := range cols {
		bc := BoardColumn{Column: c, Count: count[c.ID]}
		bc.WIPExceeded = c.WIPLimit != nil && bc.Count > *c.WIPLimit
		b.Columns = append(b.Columns, bc)
	}
	if b.Sprints == nil {
		b.Sprints = []Sprint{}
	}
	return b, nil
}

// IssueList powers the list and calendar views and "due today" on My Day.
type IssueListFilter struct {
	ProjectID int64
	DueFrom   string
	DueTo     string
	Open      bool
	Query     string
	Limit     int
	// Assignee: "me" (the caller), "none" or a person id.
	Assignee string
}

func (s *Service) ListIssues(ctx context.Context, f IssueListFilter) ([]Issue, error) {
	conds := []string{"NOT p.archived"}
	args := []any{}
	arg := func(v any) string { args = append(args, v); return "$" + strconv.Itoa(len(args)) }
	if ids, limited := access.LimitFor(ctx, access.Boards); limited {
		conds = append(conds, "i.project_id = ANY("+arg(ids)+")")
	}
	if f.ProjectID != 0 {
		conds = append(conds, "i.project_id = "+arg(f.ProjectID))
	}
	if f.DueFrom != "" {
		conds = append(conds, "i.due_date >= "+arg(f.DueFrom)+"::date")
	}
	if f.DueTo != "" {
		conds = append(conds, "i.due_date <= "+arg(f.DueTo)+"::date")
	}
	if f.Open {
		conds = append(conds, "i.completed_at IS NULL")
	}
	switch f.Assignee {
	case "":
	case "me":
		conds = append(conds, "i.assignee_id = "+arg(access.User(ctx)))
	case "none":
		conds = append(conds, "i.assignee_id IS NULL")
	default:
		n, _ := strconv.ParseInt(f.Assignee, 10, 64)
		conds = append(conds, "i.assignee_id = "+arg(n))
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		conds = append(conds, "i.search @@ websearch_to_tsquery('simple', "+arg(q)+")")
	}
	if f.Limit <= 0 || f.Limit > 500 {
		f.Limit = 500
	}
	rows, err := s.DB.Query(ctx, issueSelect+" WHERE "+strings.Join(conds, " AND ")+
		" ORDER BY i.completed_at IS NOT NULL, i.due_date NULLS LAST, CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, i.id DESC LIMIT "+arg(f.Limit), args...)
	if err != nil {
		return nil, err
	}
	return collectIssues(rows)
}

// --- Create / update ---

type IssueInput struct {
	Title         *string  `json:"title"`
	Type          *string  `json:"type"`
	Description   *string  `json:"description"`
	ColumnID      *int64   `json:"column_id"`
	ParentID      *int64   `json:"parent_id"`
	Priority      *string  `json:"priority"`
	DueDate       *string  `json:"due_date"`       // "" clears
	EstimateHours *float64 `json:"estimate_hours"` // negative clears
	SprintID      *int64   `json:"sprint_id"`      // 0 clears
	AssigneeID    *int64   `json:"assignee_id"`    // 0 unassigns
}

func (in *IssueInput) validate() error {
	if in.Title != nil {
		t := strings.TrimSpace(*in.Title)
		if t == "" || len([]rune(t)) > 300 {
			return invalid("title must be 1–300 characters")
		}
		in.Title = &t
	}
	if in.Type != nil && !validType[*in.Type] {
		return invalid("unknown type %q", *in.Type)
	}
	if in.Priority != nil && !validPriority[*in.Priority] {
		return invalid("unknown priority %q", *in.Priority)
	}
	if in.DueDate != nil && *in.DueDate != "" {
		if _, err := time.Parse("2006-01-02", *in.DueDate); err != nil {
			return invalid("due date must be YYYY-MM-DD")
		}
	}
	if in.EstimateHours != nil && *in.EstimateHours > 9999 {
		return invalid("estimate too large")
	}
	return nil
}

func (s *Service) CreateIssue(ctx context.Context, projectID int64, in IssueInput) (Issue, error) {
	if in.Title == nil {
		return Issue{}, invalid("title is required")
	}
	if err := in.validate(); err != nil {
		return Issue{}, err
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		id, err = s.createIssueTx(ctx, tx, projectID, in)
		return err
	})
	if err != nil {
		return Issue{}, err
	}
	return s.Issue(ctx, id)
}

func (s *Service) createIssueTx(ctx context.Context, tx pgx.Tx, projectID int64, in IssueInput) (int64, error) {
	var number int
	if err := tx.QueryRow(ctx, `UPDATE projects SET issue_seq = issue_seq + 1 WHERE id=$1 AND NOT archived RETURNING issue_seq`, projectID).Scan(&number); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, invalid("project not found or archived")
		}
		return 0, err
	}
	// Column: given (must belong to the project) or the first "todo" column after Backlog.
	var colID int64
	if in.ColumnID != nil {
		if err := tx.QueryRow(ctx, `SELECT id FROM board_columns WHERE id=$1 AND project_id=$2`, *in.ColumnID, projectID).Scan(&colID); err != nil {
			return 0, invalid("column does not belong to this project")
		}
	} else if err := tx.QueryRow(ctx, `SELECT id FROM board_columns WHERE project_id=$1
		ORDER BY (category = 'todo' AND lower(name) <> 'backlog') DESC, position LIMIT 1`, projectID).Scan(&colID); err != nil {
		return 0, err
	}
	if in.ParentID != nil {
		if err := checkParent(ctx, tx, projectID, *in.ParentID, 0); err != nil {
			return 0, err
		}
	}
	if in.SprintID != nil && *in.SprintID != 0 {
		if err := checkSprint(ctx, tx, projectID, *in.SprintID); err != nil {
			return 0, err
		}
	}
	str := func(p *string, def string) string {
		if p == nil {
			return def
		}
		return *p
	}
	var due *string
	if in.DueDate != nil && *in.DueDate != "" {
		due = in.DueDate
	}
	var est *float64
	if in.EstimateHours != nil && *in.EstimateHours >= 0 {
		est = in.EstimateHours
	}
	var sprint *int64
	if in.SprintID != nil && *in.SprintID != 0 {
		sprint = in.SprintID
	}
	var id int64
	err := tx.QueryRow(ctx, `INSERT INTO issues (project_id, number, parent_id, type, title, description, column_id, position,
		priority, due_date, estimate_hours, sprint_id, completed_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7, coalesce((SELECT max(position) FROM issues WHERE column_id=$7), 0) + 1024,
		        $8, $9::date, $10, $11, CASE WHEN (SELECT category FROM board_columns WHERE id=$7) = 'done' THEN now() END)
		RETURNING id`,
		projectID, number, in.ParentID, str(in.Type, "task"), *in.Title, str(in.Description, ""), colID,
		str(in.Priority, "normal"), due, est, sprint).Scan(&id)
	if err != nil {
		return 0, err
	}
	if in.AssigneeID != nil && *in.AssigneeID != 0 {
		if _, err := s.assignTx(ctx, tx, id, *in.AssigneeID); err != nil {
			return 0, err
		}
	}
	return id, activity.Record(ctx, tx, "issue", id, "created", map[string]any{"number": number})
}

func checkParent(ctx context.Context, tx pgx.Tx, projectID, parentID, selfID int64) error {
	var pProject int64
	var grand *int64
	if err := tx.QueryRow(ctx, `SELECT project_id, parent_id FROM issues WHERE id=$1`, parentID).Scan(&pProject, &grand); err != nil {
		return invalid("parent issue not found")
	}
	if pProject != projectID {
		return invalid("parent must be in the same project")
	}
	if grand != nil {
		return invalid("subtasks cannot have subtasks")
	}
	if parentID == selfID {
		return invalid("an issue cannot be its own parent")
	}
	if selfID != 0 {
		var kids int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM issues WHERE parent_id=$1`, selfID).Scan(&kids); err != nil {
			return err
		}
		if kids > 0 {
			return invalid("an issue with subtasks cannot become a subtask")
		}
	}
	return nil
}

func checkSprint(ctx context.Context, tx pgx.Tx, projectID, sprintID int64) error {
	var ok bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM sprints WHERE id=$1 AND project_id=$2 AND state <> 'closed')`, sprintID, projectID).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return invalid("sprint must be an open sprint in this project")
	}
	return nil
}

func (s *Service) UpdateIssue(ctx context.Context, id int64, in IssueInput) (Issue, error) {
	if err := in.validate(); err != nil {
		return Issue{}, err
	}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var projectID int64
		if err := tx.QueryRow(ctx, `SELECT project_id FROM issues WHERE id=$1 FOR UPDATE`, id).Scan(&projectID); err != nil {
			return err
		}
		if in.ParentID != nil && *in.ParentID != 0 {
			if err := checkParent(ctx, tx, projectID, *in.ParentID, id); err != nil {
				return err
			}
		}
		if in.SprintID != nil && *in.SprintID != 0 {
			if err := checkSprint(ctx, tx, projectID, *in.SprintID); err != nil {
				return err
			}
		}
		if in.ColumnID != nil {
			if _, err := s.moveTx(ctx, tx, id, MoveInput{ColumnID: *in.ColumnID}); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE issues SET
			title = coalesce($2, title), type = coalesce($3, type), description = coalesce($4, description),
			priority = coalesce($5, priority),
			due_date = CASE WHEN $6::text IS NULL THEN due_date WHEN $6::text = '' THEN NULL ELSE $6::date END,
			estimate_hours = CASE WHEN $7::float8 IS NULL THEN estimate_hours WHEN $7::float8 < 0 THEN NULL ELSE $7::float8 END,
			sprint_id = CASE WHEN $8::bigint IS NULL THEN sprint_id WHEN $8::bigint = 0 THEN NULL ELSE $8::bigint END,
			parent_id = CASE WHEN $9::bigint IS NULL THEN parent_id WHEN $9::bigint = 0 THEN NULL ELSE $9::bigint END,
			updated_at = now() WHERE id=$1`,
			id, in.Title, in.Type, in.Description, in.Priority, in.DueDate, in.EstimateHours, in.SprintID, in.ParentID)
		if err != nil {
			return err
		}
		var changes map[string]any
		if in.AssigneeID != nil {
			name, err := s.assignTx(ctx, tx, id, *in.AssigneeID)
			if err != nil {
				return err
			}
			if name != nil {
				changes = map[string]any{"assignee": *name}
			}
		}
		return activity.Record(ctx, tx, "issue", id, "updated", changes)
	})
	if err != nil {
		return Issue{}, err
	}
	return s.Issue(ctx, id)
}

func (s *Service) DeleteIssue(ctx context.Context, id int64) error {
	tag, err := s.DB.Exec(ctx, `DELETE FROM issues WHERE id=$1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM entity_tags WHERE entity_type='issue' AND entity_id=$1`, id)
	_, _ = s.DB.Exec(ctx, `DELETE FROM links WHERE (src_type='issue' AND src_id=$1) OR (dst_type='issue' AND dst_id=$1)`, id)
	return activity.Record(ctx, s.DB, "issue", id, "deleted", nil)
}

// --- Move (drag & drop) ---

// MoveInput places an issue in a column between two neighbours. AfterID is the
// card above the drop point, BeforeID the card below; either may be zero.
type MoveInput struct {
	ColumnID int64 `json:"column_id"`
	AfterID  int64 `json:"after_id"`
	BeforeID int64 `json:"before_id"`
}

type MoveResult struct {
	Issue       Issue `json:"issue"`
	WIPExceeded bool  `json:"wip_exceeded"`
}

func (s *Service) Move(ctx context.Context, id int64, in MoveInput) (*MoveResult, error) {
	var wip bool
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		wip, err = s.moveTx(ctx, tx, id, in)
		return err
	})
	if err != nil {
		return nil, err
	}
	is, err := s.Issue(ctx, id)
	return &MoveResult{Issue: is, WIPExceeded: wip}, err
}

const minGap = 1e-6

func (s *Service) moveTx(ctx context.Context, tx pgx.Tx, id int64, in MoveInput) (bool, error) {
	var projectID, fromCol int64
	if err := tx.QueryRow(ctx, `SELECT project_id, column_id FROM issues WHERE id=$1 FOR UPDATE`, id).Scan(&projectID, &fromCol); err != nil {
		return false, err
	}
	var category string
	var wipLimit *int
	if err := tx.QueryRow(ctx, `SELECT category, wip_limit FROM board_columns WHERE id=$1 AND project_id=$2`, in.ColumnID, projectID).
		Scan(&category, &wipLimit); err != nil {
		return false, invalid("column does not belong to this project")
	}
	neighbour := func(nid int64) (*float64, error) {
		if nid == 0 || nid == id {
			return nil, nil
		}
		var pos float64
		if err := tx.QueryRow(ctx, `SELECT position FROM issues WHERE id=$1 AND column_id=$2`, nid, in.ColumnID).Scan(&pos); err != nil {
			return nil, invalid("neighbour card is not in the target column")
		}
		return &pos, nil
	}
	compute := func() (float64, bool, error) {
		after, err := neighbour(in.AfterID)
		if err != nil {
			return 0, false, err
		}
		before, err := neighbour(in.BeforeID)
		if err != nil {
			return 0, false, err
		}
		switch {
		case after != nil && before != nil:
			return (*after + *before) / 2, *before-*after > minGap, nil
		case after != nil:
			return *after + 1024, true, nil
		case before != nil:
			return *before - 1024, true, nil
		default:
			var max float64
			if err := tx.QueryRow(ctx, `SELECT coalesce(max(position), 0) FROM issues WHERE column_id=$1 AND id <> $2`, in.ColumnID, id).Scan(&max); err != nil {
				return 0, false, err
			}
			return max + 1024, true, nil
		}
	}
	pos, ok, err := compute()
	if err != nil {
		return false, err
	}
	if !ok {
		// Neighbours too close after many inserts: renumber the column, then retry.
		if _, err := tx.Exec(ctx, `UPDATE issues SET position = r.n * 1024 FROM (
			SELECT id, row_number() OVER (ORDER BY position, id) AS n FROM issues WHERE column_id=$1) r
			WHERE issues.id = r.id`, in.ColumnID); err != nil {
			return false, err
		}
		if pos, _, err = compute(); err != nil {
			return false, err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE issues SET column_id=$2, position=$3,
		completed_at = CASE WHEN $4 = 'done' THEN coalesce(completed_at, now()) ELSE NULL END, updated_at=now() WHERE id=$1`,
		id, in.ColumnID, pos, category); err != nil {
		return false, err
	}
	if fromCol != in.ColumnID {
		var name string
		_ = tx.QueryRow(ctx, `SELECT name FROM board_columns WHERE id=$1`, in.ColumnID).Scan(&name)
		if err := activity.Record(ctx, tx, "issue", id, "moved", map[string]any{"to": name}); err != nil {
			return false, err
		}
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM issues WHERE column_id=$1 AND parent_id IS NULL`, in.ColumnID).Scan(&n); err != nil {
		return false, err
	}
	return wipLimit != nil && n > *wipLimit, nil
}

// --- Detail: subtasks, checklist, comments ---

type ChecklistItem struct {
	ID       int64  `json:"id"`
	Text     string `json:"text"`
	Done     bool   `json:"done"`
	Position int    `json:"position"`
}

type Comment struct {
	ID         int64     `json:"id"`
	Body       string    `json:"body"`
	CreatedAt  time.Time `json:"created_at"`
	AuthorName string    `json:"author_name"`
}

type IssueDetail struct {
	Issue     Issue           `json:"issue"`
	Parent    *Issue          `json:"parent"`
	Subtasks  []Issue         `json:"subtasks"`
	Checklist []ChecklistItem `json:"checklist"`
	Comments  []Comment       `json:"comments"`
	Columns   []Column        `json:"columns"`
	Sprints   []Sprint        `json:"sprints"`
}

func (s *Service) Detail(ctx context.Context, id int64) (*IssueDetail, error) {
	is, err := s.Issue(ctx, id)
	if err != nil {
		return nil, err
	}
	d := &IssueDetail{Issue: is}
	if is.ParentID != nil {
		p, err := s.Issue(ctx, *is.ParentID)
		if err == nil {
			d.Parent = &p
		}
	}
	rows, err := s.DB.Query(ctx, issueSelect+` WHERE i.parent_id=$1 ORDER BY i.completed_at IS NOT NULL, i.id`, id)
	if err != nil {
		return nil, err
	}
	if d.Subtasks, err = collectIssues(rows); err != nil {
		return nil, err
	}
	rows, err = s.DB.Query(ctx, `SELECT id, text, done, position FROM issue_checklist WHERE issue_id=$1 ORDER BY position, id`, id)
	if err != nil {
		return nil, err
	}
	if d.Checklist, err = pgx.CollectRows(rows, pgx.RowToStructByPos[ChecklistItem]); err != nil {
		return nil, err
	}
	rows, err = s.DB.Query(ctx, `SELECT c.id, c.body, c.created_at, coalesce(nullif(u.name, ''), u.email, '')
		FROM issue_comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.issue_id=$1 ORDER BY c.created_at, c.id`, id)
	if err != nil {
		return nil, err
	}
	if d.Comments, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Comment]); err != nil {
		return nil, err
	}
	if d.Columns, err = s.Columns(ctx, is.ProjectID); err != nil {
		return nil, err
	}
	if d.Sprints, err = s.Sprints(ctx, is.ProjectID); err != nil {
		return nil, err
	}
	if d.Checklist == nil {
		d.Checklist = []ChecklistItem{}
	}
	if d.Comments == nil {
		d.Comments = []Comment{}
	}
	return d, nil
}

func (s *Service) AddChecklistItem(ctx context.Context, issueID int64, text string) (ChecklistItem, error) {
	text = strings.TrimSpace(text)
	if text == "" || len([]rune(text)) > 300 {
		return ChecklistItem{}, invalid("checklist item must be 1–300 characters")
	}
	var c ChecklistItem
	err := s.DB.QueryRow(ctx, `INSERT INTO issue_checklist (issue_id, text, position)
		SELECT $1, $2, coalesce(max(position) + 1, 0) FROM issue_checklist WHERE issue_id=$1
		RETURNING id, text, done, position`, issueID, text).Scan(&c.ID, &c.Text, &c.Done, &c.Position)
	if err != nil && strings.Contains(err.Error(), "foreign key") {
		return c, pgx.ErrNoRows
	}
	return c, err
}

func (s *Service) UpdateChecklistItem(ctx context.Context, id int64, text *string, done *bool) (ChecklistItem, error) {
	if text != nil {
		t := strings.TrimSpace(*text)
		if t == "" || len([]rune(t)) > 300 {
			return ChecklistItem{}, invalid("checklist item must be 1–300 characters")
		}
		text = &t
	}
	var c ChecklistItem
	err := s.DB.QueryRow(ctx, `UPDATE issue_checklist SET text=coalesce($2, text), done=coalesce($3, done) WHERE id=$1
		RETURNING id, text, done, position`, id, text, done).Scan(&c.ID, &c.Text, &c.Done, &c.Position)
	return c, err
}

func (s *Service) AddComment(ctx context.Context, issueID int64, body string) (Comment, error) {
	body = strings.TrimSpace(body)
	if body == "" {
		return Comment{}, invalid("comment is empty")
	}
	var c Comment
	err := s.DB.QueryRow(ctx, `INSERT INTO issue_comments (issue_id, body, author_id) VALUES ($1,$2, nullif($3::bigint, 0))
		RETURNING id, body, created_at, coalesce((SELECT coalesce(nullif(name, ''), email) FROM users WHERE id = nullif($3::bigint, 0)), '')`,
		issueID, body, access.User(ctx)).Scan(&c.ID, &c.Body, &c.CreatedAt, &c.AuthorName)
	if err != nil && strings.Contains(err.Error(), "foreign key") {
		return c, pgx.ErrNoRows
	}
	if err != nil {
		return c, err
	}
	_ = activity.Record(ctx, s.DB, "issue", issueID, "commented", nil)
	s.notifyMentions(ctx, issueID, body)
	s.syncComment(ctx, issueID, c)
	return c, nil
}

// --- Ticket -> issue ---

// FromTicket creates an issue from a helpdesk ticket and links the two.
func (s *Service) FromTicket(ctx context.Context, ticketID, projectID int64, columnID *int64) (Issue, error) {
	if !access.AllowsIn(ctx, access.Boards, projectID) {
		return Issue{}, pgx.ErrNoRows
	}
	b, err := s.Tickets.TicketBrief(ctx, ticketID)
	if err != nil {
		if errors.Is(err, entity.ErrNotFound) {
			return Issue{}, pgx.ErrNoRows
		}
		return Issue{}, err
	}
	title := strings.TrimSpace(b.Subject)
	if title == "" {
		title = "Ticket #" + strconv.FormatInt(ticketID, 10)
	}
	if r := []rune(title); len(r) > 300 {
		title = string(r[:300])
	}
	who := b.RequesterEmail
	if b.RequesterName != "" {
		who = b.RequesterName + " <" + b.RequesterEmail + ">"
	}
	desc := fmt.Sprintf("From ticket #%d (%s).", ticketID, who)
	if text := strings.TrimSpace(b.FirstText); text != "" {
		var quote strings.Builder
		for _, line := range strings.Split(text, "\n") {
			quote.WriteString("> " + line + "\n")
		}
		desc += "\n\n" + quote.String()
	}
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		if id, err = s.createIssueTx(ctx, tx, projectID, IssueInput{Title: &title, Description: &desc, ColumnID: columnID}); err != nil {
			return err
		}
		if err := links.Add(ctx, tx, "ticket", ticketID, "issue", id, "converted"); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "issue_created", map[string]any{"issue_id": id})
	})
	if err != nil {
		return Issue{}, err
	}
	return s.Issue(ctx, id)
}

// ResolveIssue implements entity.Resolver for "issue".
func (s *Service) ResolveIssue(ctx context.Context, id int64) (string, string, error) {
	var key, title string
	var projectID int64
	err := s.DB.QueryRow(ctx, `SELECT p.key || '-' || i.number, i.title, i.project_id FROM issues i JOIN projects p ON p.id=i.project_id WHERE i.id=$1`, id).
		Scan(&key, &title, &projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", fmt.Errorf("issue %d: %w", id, entity.ErrNotFound)
	}
	if err != nil {
		return "", "", err
	}
	return key + " " + title, fmt.Sprintf("/boards/%d?issue=%d", projectID, id), nil
}

func (s *Service) SetTag(ctx context.Context, issueID, tagID int64, on bool) error {
	var err error
	if on {
		_, err = s.DB.Exec(ctx, `INSERT INTO entity_tags (tag_id, entity_type, entity_id)
			SELECT $1, 'issue', $2 WHERE EXISTS (SELECT 1 FROM issues WHERE id=$2) ON CONFLICT DO NOTHING`, tagID, issueID)
	} else {
		_, err = s.DB.Exec(ctx, `DELETE FROM entity_tags WHERE tag_id=$1 AND entity_type='issue' AND entity_id=$2`, tagID, issueID)
	}
	return err
}

// IssueIDByKey maps "WD-12" to an issue id (used by KB [[issue:WD-12]] mentions).
func (s *Service) IssueIDByKey(ctx context.Context, key string) (int64, error) {
	i := strings.LastIndex(key, "-")
	if i <= 0 {
		return 0, entity.ErrNotFound
	}
	n, err := strconv.Atoi(key[i+1:])
	if err != nil {
		return 0, entity.ErrNotFound
	}
	var id int64
	err = s.DB.QueryRow(ctx, `SELECT i.id FROM issues i JOIN projects p ON p.id=i.project_id WHERE p.key=$1 AND i.number=$2`,
		strings.ToUpper(key[:i]), n).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, entity.ErrNotFound
	}
	return id, err
}

// DueRef is an open issue with a due date (for the CRM calendar and ICS feed).
type DueRef struct {
	ID    int64  `json:"id"`
	Key   string `json:"key"`
	Title string `json:"title"`
	Due   string `json:"due"` // YYYY-MM-DD
	Href  string `json:"href"`
}

func (s *Service) DueBetween(ctx context.Context, from, to string) ([]DueRef, error) {
	rows, err := s.DB.Query(ctx, `SELECT i.id, p.key || '-' || i.number, i.title, to_char(i.due_date, 'YYYY-MM-DD'),
		'/boards/' || i.project_id || '?issue=' || i.id
		FROM issues i JOIN projects p ON p.id = i.project_id
		WHERE NOT p.archived AND i.completed_at IS NULL AND i.due_date BETWEEN $1::date AND $2::date
		  AND ($3::bigint[] IS NULL OR i.project_id = ANY($3))
		ORDER BY i.due_date, i.id`, from, to, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[DueRef])
	if out == nil {
		out = []DueRef{}
	}
	return out, err
}

// notifyMentions tells each person @mentioned in a comment who can see the
// board. The comment is saved already, so a failure is only logged.
func (s *Service) notifyMentions(ctx context.Context, issueID int64, body string) {
	ids := mention.IDs(body)
	if len(ids) == 0 {
		return
	}
	var project int64
	var key, title string
	if err := s.DB.QueryRow(ctx, `SELECT i.project_id, p.key || '-' || i.number, i.title FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id=$1`, issueID).
		Scan(&project, &key, &title); err != nil {
		slog.Warn("mentions: issue", "issue", issueID, "err", err)
		return
	}
	actor := access.User(ctx)
	for _, uid := range ids {
		if _, err := auth.CanSee(ctx, s.DB, uid, access.Boards, &project); err != nil {
			continue
		}
		if err := notify.Send(ctx, s.DB, uid, actor, "mention", key+" "+title,
			"You were mentioned in a comment: “"+mention.Snippet(body, 160)+"”", fmt.Sprintf("/boards/%d?issue=%d", project, issueID)); err != nil {
			slog.Warn("mentions: notify", "issue", issueID, "err", err)
		}
	}
}
