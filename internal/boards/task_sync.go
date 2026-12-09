package boards

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
)

// linkedTickets lists tickets linked to a task, in either direction.
func (s *Service) linkedTickets(ctx context.Context, issueID int64) ([]int64, error) {
	rows, err := s.DB.Query(ctx, `SELECT DISTINCT CASE WHEN src_type = 'ticket' THEN src_id ELSE dst_id END
		FROM links WHERE (src_type = 'issue' AND src_id = $1 AND dst_type = 'ticket')
		              OR (dst_type = 'issue' AND dst_id = $1 AND src_type = 'ticket')`, issueID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[int64])
}

// syncComment copies a new task comment onto every linked ticket as a
// private note. The comment is already saved, so a failure here is logged
// rather than undoing it.
func (s *Service) syncComment(ctx context.Context, issueID int64, c Comment) {
	if s.Tickets == nil {
		return
	}
	ids, err := s.linkedTickets(ctx, issueID)
	if err != nil || len(ids) == 0 {
		if err != nil {
			slog.Warn("task sync: linked tickets", "issue", issueID, "err", err)
		}
		return
	}
	var key, title string
	if err := s.DB.QueryRow(ctx, `SELECT p.key || '-' || i.number, i.title FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id=$1`, issueID).Scan(&key, &title); err != nil {
		slog.Warn("task sync: issue", "issue", issueID, "err", err)
		return
	}
	who := ""
	if c.AuthorName != "" {
		who = " by " + c.AuthorName
	}
	body := fmt.Sprintf("Comment on task %s (%s)%s:\n\n%s", key, title, who, c.Body)
	for _, t := range ids {
		if err := s.Tickets.AddTaskNote(ctx, t, issueID, body); err != nil {
			slog.Warn("task sync: note", "issue", issueID, "ticket", t, "err", err)
		}
	}
}

// Thread is the email conversation of the tickets linked to a task.
type Thread struct {
	Tickets []helpdesk.ThreadTicket `json:"tickets"`
	Items   []helpdesk.ThreadItem   `json:"items"`
}

func (s *Service) Thread(ctx context.Context, issueID int64) (Thread, error) {
	out := Thread{Tickets: []helpdesk.ThreadTicket{}, Items: []helpdesk.ThreadItem{}}
	if s.Tickets == nil {
		return out, nil
	}
	ids, err := s.linkedTickets(ctx, issueID)
	if err != nil {
		return out, err
	}
	out.Tickets, out.Items, err = s.Tickets.TicketThread(ctx, ids)
	return out, err
}
