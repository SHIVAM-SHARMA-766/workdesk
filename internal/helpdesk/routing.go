package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Routing is where new tickets of one address (a mailbox or an alias) go,
// besides its client. On an alias an empty value means the mailbox's.
type Routing struct {
	// GroupID: a group of the address's client.
	GroupID *int64 `json:"group_id"`
	// Priority: low, normal, high, urgent; "" = normal (alias: the mailbox's).
	Priority string `json:"priority"`
	// Assign: "u<id>" a person, "t<id>" a team's members in turn, "none"
	// nobody (an alias that does not follow its mailbox), "" not set.
	Assign string  `json:"assign"`
	TagIDs []int64 `json:"tag_ids"`
}

const maxRouteTags = 10

// routeFor is the routing of mail that came in on alias al (nil = the
// mailbox's own address). An alias of another client does not use the
// mailbox's group; its tags add to the mailbox's.
func (m *Mailbox) routeFor(al *Alias) Routing {
	r := m.Routing
	if al == nil {
		return r
	}
	if al.ProjectID != nil && changedID(al.ProjectID, m.ProjectID) {
		r.GroupID = nil
	}
	if al.Routing.GroupID != nil {
		r.GroupID = al.Routing.GroupID
	}
	if al.Routing.Priority != "" {
		r.Priority = al.Routing.Priority
	}
	if al.Routing.Assign != "" {
		r.Assign = al.Routing.Assign
	}
	r.TagIDs = dedupe(append(slices.Clone(r.TagIDs), al.Routing.TagIDs...))
	return r
}

// assignTarget splits Assign into its kind ('u' or 't') and id; 0 for nobody.
func (r Routing) assignTarget() (byte, int64) {
	if len(r.Assign) < 2 || (r.Assign[0] != 'u' && r.Assign[0] != 't') {
		return 0, 0
	}
	id, err := strconv.ParseInt(r.Assign[1:], 10, 64)
	if err != nil || id <= 0 {
		return 0, 0
	}
	return r.Assign[0], id
}

// check validates a routing for an address whose client is project.
func (r *Routing) check(ctx context.Context, q rowQueryer, address string, project *int64) error {
	bad := func(format string, a ...any) error {
		return badRequest(fmt.Sprintf("Routing for %s: ", address) + fmt.Sprintf(format, a...))
	}
	if r.GroupID != nil && *r.GroupID <= 0 {
		r.GroupID = nil
	}
	if r.GroupID != nil {
		var gp int64
		if err := q.QueryRow(ctx, `SELECT project_id FROM ticket_groups WHERE id=$1`, *r.GroupID).Scan(&gp); errors.Is(err, pgx.ErrNoRows) {
			return bad("that group no longer exists.")
		} else if err != nil {
			return err
		}
		if project == nil || gp != *project {
			return bad("that group belongs to another client.")
		}
	}
	if r.Priority != "" && !validPriority[r.Priority] {
		return bad("unknown priority.")
	}
	if r.Assign != "" && r.Assign != "none" {
		switch kind, id := r.assignTarget(); kind {
		case 'u':
			if _, err := auth.Assignee(ctx, q, id, access.Tickets, project); err != nil {
				var he *httpx.Error
				if errors.As(err, &he) {
					return bad("%s", he.Message)
				}
				return err
			}
		case 't':
			if err := q.QueryRow(ctx, `SELECT id FROM teams WHERE id=$1`, id).Scan(new(int64)); errors.Is(err, pgx.ErrNoRows) {
				return bad("that team no longer exists.")
			} else if err != nil {
				return err
			}
		default:
			return bad("choose a person or a team.")
		}
	}
	r.TagIDs = dedupe(r.TagIDs)
	if len(r.TagIDs) > maxRouteTags {
		return bad("%d tags at most.", maxRouteTags)
	}
	var missing int
	if err := q.QueryRow(ctx, `SELECT count(*) FROM unnest($1::bigint[]) x WHERE NOT EXISTS (SELECT 1 FROM tags WHERE id = x)`, r.TagIDs).Scan(&missing); err != nil {
		return err
	}
	if missing > 0 {
		return bad("a tag no longer exists.")
	}
	return nil
}

type rowQueryer interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// group is the routing's group when it still exists in project, else nil.
func (r Routing) group(ctx context.Context, q rowQueryer, project *int64) (*int64, error) {
	if r.GroupID == nil || project == nil {
		return nil, nil
	}
	var id int64
	err := q.QueryRow(ctx, `SELECT id FROM ticket_groups WHERE id=$1 AND project_id=$2`, *r.GroupID, *project).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &id, err
}

// place puts a new ticket in its group and sets priority and tags, before
// the rules run (so a rule can still decide otherwise). A newsletter keeps
// its priority: high would lift it out of Updates into the inbox.
func (r Routing) place(ctx context.Context, tx pgx.Tx, ticketID int64, address string) error {
	var project *int64
	var automated bool
	if err := tx.QueryRow(ctx, `SELECT project_id, automated FROM tickets WHERE id=$1`, ticketID).Scan(&project, &automated); err != nil {
		return err
	}
	did := map[string]any{"address": address}
	g, err := r.group(ctx, tx, project)
	if err != nil {
		return err
	}
	if g != nil {
		var name string
		if err := tx.QueryRow(ctx, `UPDATE tickets t SET group_id=g.id FROM ticket_groups g WHERE t.id=$1 AND g.id=$2 RETURNING g.name`, ticketID, *g).Scan(&name); err != nil {
			return err
		}
		did["group"] = name
	}
	if r.Priority != "" && r.Priority != "normal" && !automated {
		if _, err := tx.Exec(ctx, `UPDATE tickets SET priority=$2 WHERE id=$1`, ticketID, r.Priority); err != nil {
			return err
		}
		did["priority"] = r.Priority
	}
	if len(r.TagIDs) > 0 {
		tag, err := tx.Exec(ctx, `INSERT INTO entity_tags (tag_id, entity_type, entity_id)
			SELECT id, 'ticket', $2 FROM tags WHERE id = ANY($1) ON CONFLICT DO NOTHING`, r.TagIDs, ticketID)
		if err != nil {
			return err
		}
		if n := tag.RowsAffected(); n > 0 {
			did["tags"] = n
		}
	}
	if len(did) == 1 {
		return nil
	}
	return activity.Record(ctx, tx, "ticket", ticketID, "routed", did)
}

// assign gives a new ticket to the routing's person or team, after the rules
// and only if none of them gave it to someone. Someone away or without access
// is passed over: the ticket stays unassigned and its team is told as usual.
func (r Routing) assign(ctx context.Context, tx pgx.Tx, ticketID int64, address string) error {
	kind, target := r.assignTarget()
	if kind == 0 {
		return nil
	}
	var cur, project *int64
	var subject, status string
	var automated bool
	if err := tx.QueryRow(ctx, `SELECT assignee_id, project_id, subject, status, automated FROM tickets WHERE id=$1 FOR UPDATE`, ticketID).
		Scan(&cur, &project, &subject, &status, &automated); err != nil {
		return err
	}
	if cur != nil || automated || (status != "new" && status != "open") {
		return nil
	}
	var who int64
	var name string
	if kind == 't' {
		var err error
		if who, name, err = teamRoundRobin(ctx, tx, target, ticketID); err != nil {
			return err
		}
	} else {
		var away bool
		if err := tx.QueryRow(ctx, `SELECT `+auth.AwaySQL+` FROM users u WHERE u.id=$1`, target).Scan(&away); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if !away {
			n, err := auth.Assignee(ctx, tx, target, access.Tickets, project)
			if err == nil {
				who, name = target, n
			} else if !errors.As(err, new(*httpx.Error)) {
				return err
			}
		}
	}
	if who == 0 {
		return nil
	}
	if _, err := tx.Exec(ctx, `UPDATE tickets SET assignee_id=$2 WHERE id=$1`, ticketID, who); err != nil {
		return err
	}
	if err := activity.Record(ctx, tx, "ticket", ticketID, "updated", map[string]any{"assignee": name, "by_routing": address}); err != nil {
		return err
	}
	if subject == "" {
		subject = "(no subject)"
	}
	return notify.Send(ctx, tx, who, 0, "ticket_assigned", fmt.Sprintf("#%d %s", ticketID, subject),
		fmt.Sprintf("New ticket for you: mail to %s comes to you.", address), fmt.Sprintf("/tickets/%d", ticketID))
}
