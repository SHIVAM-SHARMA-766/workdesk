package boards

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
)

// assignTx gives a task to someone (0 = nobody), checked against its board,
// and tells the new assignee. It returns the new name ("" = unassigned), or
// nil when nothing changed.
func (s *Service) assignTx(ctx context.Context, tx pgx.Tx, id, to int64) (*string, error) {
	var cur *int64
	var project int64
	var key, title string
	if err := tx.QueryRow(ctx, `SELECT i.assignee_id, i.project_id, p.key || '-' || i.number, i.title
		FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id=$1`, id).Scan(&cur, &project, &key, &title); err != nil {
		return nil, err
	}
	if to < 0 {
		return nil, invalid("unknown person")
	}
	if (to == 0 && cur == nil) || (cur != nil && *cur == to) {
		return nil, nil
	}
	name := ""
	var next *int64
	if to != 0 {
		n, err := auth.Assignee(ctx, tx, to, access.Boards, &project)
		if err != nil {
			return nil, err
		}
		name, next = n, &to
	}
	if _, err := tx.Exec(ctx, `UPDATE issues SET assignee_id=$2, updated_at=now() WHERE id=$1`, id, next); err != nil {
		return nil, err
	}
	if next != nil {
		if err := notify.Send(ctx, tx, to, access.User(ctx), "issue_assigned", key+" "+title, "A task was assigned to you.",
			fmt.Sprintf("/boards/%d?issue=%d", project, id)); err != nil {
			return nil, err
		}
	}
	return &name, nil
}
