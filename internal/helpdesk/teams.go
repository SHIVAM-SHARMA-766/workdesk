package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/mention"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Team is a set of agents covering ticket projects and/or groups.
type Team struct {
	ID          int64   `json:"id"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Color       string  `json:"color"`
	LeadID      *int64  `json:"lead_id"`
	Members     []int64 `json:"members"`
	ProjectIDs  []int64 `json:"project_ids"`
	GroupIDs    []int64 `json:"group_ids"`
	AutoAssign  bool    `json:"auto_assign"` // new tickets go to members in turn
	// Counts for the list page.
	Available   int `json:"available"`    // members not away
	OpenTickets int `json:"open_tickets"` // new/open/pending tickets it covers
	Unassigned  int `json:"unassigned"`   // … of which nobody owns
}

// TeamRef is how a ticket names the teams covering it.
type TeamRef struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

// covers is the SQL test "team <team> covers ticket t".
func covers(team string) string {
	return `(EXISTS (SELECT 1 FROM team_groups tg WHERE tg.team_id = ` + team + ` AND tg.group_id = t.group_id)
		OR EXISTS (SELECT 1 FROM team_projects tp WHERE tp.team_id = ` + team + ` AND tp.project_id = t.project_id))`
}

const teamCols = `tm.id, tm.name, tm.description, tm.color, tm.lead_id, tm.auto_assign,
	coalesce((SELECT array_agg(m.user_id ORDER BY m.user_id) FROM team_members m WHERE m.team_id = tm.id), '{}'),
	coalesce((SELECT array_agg(p.project_id ORDER BY p.project_id) FROM team_projects p WHERE p.team_id = tm.id), '{}'),
	coalesce((SELECT array_agg(g.group_id ORDER BY g.group_id) FROM team_groups g WHERE g.team_id = tm.id), '{}'),
	(SELECT count(*) FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = tm.id AND u.status = 'active' AND NOT ` + auth.AwaySQL + `)::int,
	(SELECT count(*) FROM tickets t WHERE t.status IN ('new','open','pending') AND t.deleted_at IS NULL AND ` + "%[1]s" + `)::int,
	(SELECT count(*) FROM tickets t WHERE t.status IN ('new','open','pending') AND t.deleted_at IS NULL AND t.assignee_id IS NULL AND ` + "%[1]s" + `)::int`

func teamSelect() string { return fmt.Sprintf("SELECT "+teamCols+" FROM teams tm", covers("tm.id")) }

func scanTeam(r pgx.Row) (Team, error) {
	var t Team
	err := r.Scan(&t.ID, &t.Name, &t.Description, &t.Color, &t.LeadID, &t.AutoAssign, &t.Members, &t.ProjectIDs, &t.GroupIDs, &t.Available, &t.OpenTickets, &t.Unassigned)
	return t, err
}

func (s *Service) Teams(ctx context.Context) ([]Team, error) {
	rows, err := s.DB.Query(ctx, teamSelect()+` ORDER BY lower(tm.name)`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Team, error) { return scanTeam(r) })
	if out == nil {
		out = []Team{}
	}
	return out, err
}

func (s *Service) Team(ctx context.Context, id int64) (Team, error) {
	t, err := scanTeam(s.DB.QueryRow(ctx, teamSelect()+` WHERE tm.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return t, httpx.ErrNotFound
	}
	return t, err
}

// TeamInput: nil fields stay as they are on update.
type TeamInput struct {
	Name        *string  `json:"name"`
	Description *string  `json:"description"`
	Color       *string  `json:"color"`
	LeadID      *int64   `json:"lead_id"` // 0 = no lead
	Members     *[]int64 `json:"members"`
	ProjectIDs  *[]int64 `json:"project_ids"`
	GroupIDs    *[]int64 `json:"group_ids"`
	AutoAssign  *bool    `json:"auto_assign"`
}

func teamErr(msg string) error { return httpx.NewError(http.StatusBadRequest, "invalid_team", msg) }

func (s *Service) SaveTeam(ctx context.Context, id int64, in TeamInput) (Team, error) {
	cur := Team{Color: "#6366f1", Members: []int64{}, ProjectIDs: []int64{}, GroupIDs: []int64{}}
	isNew := id == 0
	if !isNew {
		var err error
		if cur, err = s.Team(ctx, id); err != nil {
			return cur, err
		}
	} else if in.Name == nil {
		return cur, teamErr("Give the team a name.")
	}
	if in.Name != nil {
		cur.Name = strings.TrimSpace(*in.Name)
	}
	if in.Description != nil {
		cur.Description = strings.TrimSpace(*in.Description)
	}
	if in.Color != nil {
		cur.Color = *in.Color
	}
	if in.Members != nil {
		cur.Members = dedupe(*in.Members)
	}
	if in.ProjectIDs != nil {
		cur.ProjectIDs = dedupe(*in.ProjectIDs)
	}
	if in.GroupIDs != nil {
		cur.GroupIDs = dedupe(*in.GroupIDs)
	}
	if in.AutoAssign != nil {
		cur.AutoAssign = *in.AutoAssign
	}
	if in.LeadID != nil {
		cur.LeadID = in.LeadID
		if *in.LeadID == 0 {
			cur.LeadID = nil
		}
	}
	switch {
	case cur.Name == "" || len([]rune(cur.Name)) > 60:
		return cur, teamErr("The name must be 1–60 characters.")
	case len([]rune(cur.Description)) > 300:
		return cur, teamErr("Keep the description under 300 characters.")
	case !hexColor.MatchString(cur.Color):
		return cur, teamErr("Pick a colour.")
	case cur.LeadID != nil && !slices.Contains(cur.Members, *cur.LeadID):
		return cur, teamErr("The lead must be a member of the team.")
	}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		// Members must be able to work tickets (active, not viewers, Tickets module).
		for _, uid := range cur.Members {
			if _, err := auth.Assignee(ctx, tx, uid, access.Tickets, nil); err != nil {
				var he *httpx.Error
				if errors.As(err, &he) && !strings.Contains(he.Message, "cannot see") {
					return teamErr(he.Message)
				}
				if !errors.As(err, &he) {
					return err
				}
			}
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM ticket_projects WHERE id = ANY($1)`, cur.ProjectIDs).Scan(&n); err != nil {
			return err
		}
		if n != len(cur.ProjectIDs) {
			return teamErr("A client no longer exists. Reload and try again.")
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM ticket_groups WHERE id = ANY($1)`, cur.GroupIDs).Scan(&n); err != nil {
			return err
		}
		if n != len(cur.GroupIDs) {
			return teamErr("A group no longer exists. Reload and try again.")
		}
		if id == 0 {
			if err := tx.QueryRow(ctx, `INSERT INTO teams (name, description, color, lead_id, auto_assign) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
				cur.Name, cur.Description, cur.Color, cur.LeadID, cur.AutoAssign).Scan(&id); err != nil {
				return err
			}
		} else if _, err := tx.Exec(ctx, `UPDATE teams SET name=$2, description=$3, color=$4, lead_id=$5, auto_assign=$6, updated_at=now() WHERE id=$1`,
			id, cur.Name, cur.Description, cur.Color, cur.LeadID, cur.AutoAssign); err != nil {
			return err
		}
		for _, q := range []struct {
			table, col string
			ids        []int64
		}{{"team_members", "user_id", cur.Members}, {"team_projects", "project_id", cur.ProjectIDs}, {"team_groups", "group_id", cur.GroupIDs}} {
			if _, err := tx.Exec(ctx, `DELETE FROM `+q.table+` WHERE team_id=$1 AND NOT (`+q.col+` = ANY($2))`, id, q.ids); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO `+q.table+` (team_id, `+q.col+`) SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING`, id, q.ids); err != nil {
				return err
			}
		}
		return activity.Record(ctx, tx, "team", id, map[bool]string{true: "created", false: "updated"}[isNew], map[string]any{"name": cur.Name})
	})
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return cur, teamErr("Another team already has that name.")
	}
	if err != nil {
		return cur, err
	}
	return s.Team(ctx, id)
}

func (s *Service) DeleteTeam(ctx context.Context, id int64) error {
	var name string
	if err := s.DB.QueryRow(ctx, `DELETE FROM teams WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
		return err
	}
	_, _ = s.DB.Exec(ctx, `UPDATE automation_rules SET enabled=false WHERE actions @> jsonb_build_array(jsonb_build_object('type', 'assign_team', 'value', $1::text))`, fmt.Sprint(id))
	return activity.Record(ctx, s.DB, "team", id, "deleted", map[string]any{"name": name})
}

func dedupe(ids []int64) []int64 {
	out := []int64{}
	for _, v := range ids {
		if v > 0 && !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	return out
}

// ticketTeams names the teams covering a ticket.
func ticketTeams(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, ticketID int64) ([]TeamRef, error) {
	rows, err := q.Query(ctx, `SELECT tm.id, tm.name, tm.color FROM teams tm, tickets t WHERE t.id=$1 AND `+covers("tm.id")+` ORDER BY lower(tm.name)`, ticketID)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[TeamRef])
	if out == nil {
		out = []TeamRef{}
	}
	return out, err
}

// coveringMembers are the people on teams covering a ticket who can see it
// and are not away.
func coveringMembers(ctx context.Context, tx pgx.Tx, ticketID int64) ([]int64, error) {
	var project *int64
	if err := tx.QueryRow(ctx, `SELECT project_id FROM tickets WHERE id=$1`, ticketID).Scan(&project); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT DISTINCT m.user_id FROM team_members m JOIN teams tm ON tm.id = m.team_id JOIN users u ON u.id = m.user_id, tickets t
		WHERE t.id=$1 AND NOT `+auth.AwaySQL+` AND `+covers("tm.id")+` ORDER BY m.user_id`, ticketID)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return nil, err
	}
	out := ids[:0]
	for _, uid := range ids {
		if _, err := auth.Assignee(ctx, tx, uid, access.Tickets, project); err == nil {
			out = append(out, uid)
		} else if !errors.As(err, new(*httpx.Error)) {
			return nil, err
		}
	}
	return out, nil
}

// notifyTeam tells the covering team about a ticket (kind ticket_new or
// ticket_reply).
func notifyTeam(ctx context.Context, tx pgx.Tx, ticketID int64, kind, title, body string) error {
	who, err := coveringMembers(ctx, tx, ticketID)
	if err != nil {
		return err
	}
	for _, uid := range who {
		if err := notify.Send(ctx, tx, uid, 0, kind, title, body, fmt.Sprintf("/tickets/%d", ticketID)); err != nil {
			return err
		}
	}
	return nil
}

// teamAutoAssign gives a new unowned ticket to the next member of the first
// covering team (by name) that shares tickets in turn. False when no such
// team covers it or nobody on it can take the ticket.
func teamAutoAssign(ctx context.Context, tx pgx.Tx, ticketID int64, subject string) (bool, error) {
	rows, err := tx.Query(ctx, `SELECT tm.id, tm.name FROM teams tm, tickets t WHERE t.id=$1 AND tm.auto_assign AND `+covers("tm.id")+`
		ORDER BY lower(tm.name)`, ticketID)
	if err != nil {
		return false, err
	}
	type team struct {
		ID   int64
		Name string
	}
	teams, err := pgx.CollectRows(rows, pgx.RowToStructByPos[team])
	if err != nil {
		return false, err
	}
	for _, tm := range teams {
		who, name, err := teamRoundRobin(ctx, tx, tm.ID, ticketID)
		if err != nil {
			return false, err
		}
		if who == 0 {
			continue
		}
		if _, err := tx.Exec(ctx, `UPDATE tickets SET assignee_id=$2 WHERE id=$1`, ticketID, who); err != nil {
			return false, err
		}
		if err := activity.Record(ctx, tx, "ticket", ticketID, "updated", map[string]any{"assignee": name, "by_team": tm.Name}); err != nil {
			return false, err
		}
		return true, notify.Send(ctx, tx, who, 0, "ticket_assigned", fmt.Sprintf("#%d %s", ticketID, subject),
			fmt.Sprintf("New ticket for you: %s shares new tickets in turn.", tm.Name), fmt.Sprintf("/tickets/%d", ticketID))
	}
	return false, nil
}

// teamRoundRobin picks the next available member of a team who can take the
// ticket, after the one it picked last. 0 when nobody can.
func teamRoundRobin(ctx context.Context, tx pgx.Tx, teamID, ticketID int64) (int64, string, error) {
	var last *int64
	if err := tx.QueryRow(ctx, `SELECT rr_last FROM teams WHERE id=$1 FOR UPDATE`, teamID).Scan(&last); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, "", nil
		}
		return 0, "", err
	}
	var project *int64
	if err := tx.QueryRow(ctx, `SELECT project_id FROM tickets WHERE id=$1`, ticketID).Scan(&project); err != nil {
		return 0, "", err
	}
	rows, err := tx.Query(ctx, `SELECT m.user_id FROM team_members m JOIN users u ON u.id = m.user_id
		WHERE m.team_id=$1 AND NOT `+auth.AwaySQL+` ORDER BY m.user_id`, teamID)
	if err != nil {
		return 0, "", err
	}
	members, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return 0, "", err
	}
	if last != nil {
		// Start after the last pick (by id order, so a removed member does not reset the turn).
		i := 0
		for i < len(members) && members[i] <= *last {
			i++
		}
		members = append(members[i:], members[:i]...)
	}
	for _, uid := range members {
		name, err := auth.Assignee(ctx, tx, uid, access.Tickets, project)
		if errors.As(err, new(*httpx.Error)) {
			continue
		}
		if err != nil {
			return 0, "", err
		}
		if _, err := tx.Exec(ctx, `UPDATE teams SET rr_last=$2 WHERE id=$1`, teamID, uid); err != nil {
			return 0, "", err
		}
		return uid, name, nil
	}
	return 0, "", nil
}

// ---- HTTP ----

func (h *Handler) listTeams(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.Teams(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) saveTeam(w http.ResponseWriter, r *http.Request) {
	var id int64
	if r.PathValue("id") != "" {
		var err error
		if id, err = pathID(r, "id"); err != nil {
			fail(w, r, err)
			return
		}
	}
	var in TeamInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	t, err := h.Svc.SaveTeam(r.Context(), id, in)
	if err != nil {
		fail(w, r, err)
		return
	}
	status := http.StatusOK
	if id == 0 {
		status = http.StatusCreated
	}
	httpx.JSON(w, status, t)
}

func (h *Handler) deleteTeam(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.DeleteTeam(r.Context(), id); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// notifyInbound tells people about customer mail: a new ticket goes to the
// covering team unless a rule already gave it to someone (who was told);
// a reply goes to the owner, or to the team while nobody owns it.
// Automated mail, spam and old mail from a backfill tell nobody.
func (s *Service) notifyInbound(ctx context.Context, tx pgx.Tx, ticketID int64, p *Parsed, created bool) error {
	if s.now().Sub(p.Date) > ackMaxAge {
		return nil
	}
	var assignee *int64
	var status, subject string
	var automated bool
	if err := tx.QueryRow(ctx, `SELECT assignee_id, status, subject, automated FROM tickets WHERE id=$1`, ticketID).Scan(&assignee, &status, &subject, &automated); err != nil {
		return err
	}
	if automated || status == "spam" {
		return nil
	}
	if subject == "" {
		subject = "(no subject)"
	}
	who := p.From.Name
	if who == "" {
		who = p.From.Email
	}
	title := fmt.Sprintf("#%d %s", ticketID, subject)
	switch {
	case created && assignee == nil:
		if picked, err := teamAutoAssign(ctx, tx, ticketID, subject); err != nil || picked {
			return err // the person picked was told
		}
		return notifyTeam(ctx, tx, ticketID, "ticket_new", title, "New ticket from "+who+".")
	case created:
		return nil
	case assignee != nil:
		return notify.Send(ctx, tx, *assignee, 0, "ticket_reply", title, who+" replied.", fmt.Sprintf("/tickets/%d", ticketID))
	default:
		return notifyTeam(ctx, tx, ticketID, "ticket_reply", title, who+" replied (nobody owns this ticket yet).")
	}
}

// notifyMentions tells each person @mentioned in a note who can see the
// ticket (others are left out: the link would not open for them).
func notifyMentions(ctx context.Context, tx pgx.Tx, ticketID int64, body string) error {
	ids := mention.IDs(body)
	if len(ids) == 0 {
		return nil
	}
	var project *int64
	var subject string
	if err := tx.QueryRow(ctx, `SELECT project_id, subject FROM tickets WHERE id=$1`, ticketID).Scan(&project, &subject); err != nil {
		return err
	}
	if subject == "" {
		subject = "(no subject)"
	}
	actor := access.User(ctx)
	for _, uid := range ids {
		if _, err := auth.CanSee(ctx, tx, uid, access.Tickets, project); err != nil {
			if errors.As(err, new(*httpx.Error)) {
				continue
			}
			return err
		}
		if err := notify.Send(ctx, tx, uid, actor, "mention", fmt.Sprintf("#%d %s", ticketID, subject),
			"You were mentioned in a note: “"+mention.Snippet(body, 160)+"”", fmt.Sprintf("/tickets/%d", ticketID)); err != nil {
			return err
		}
	}
	return nil
}
