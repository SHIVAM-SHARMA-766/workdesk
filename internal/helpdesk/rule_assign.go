package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

func isAssign(t string) bool { return t == "assign" || t == "assign_round_robin" || t == "assign_team" }

// personIDs reads "3, 7,9" into distinct positive ids, in order.
func personIDs(v string) []int64 {
	var out []int64
	for _, p := range strings.Split(v, ",") {
		if n, err := strconv.ParseInt(strings.TrimSpace(p), 10, 64); err == nil && n > 0 && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out
}

// ruleAssign gives a ticket to a person (assign) or to the next person in
// turn (assign_round_robin). A ticket someone already owns is left alone,
// and people who cannot take it (inactive, viewer, no access to the
// ticket's project) are passed over; with nobody eligible nothing happens.
func ruleAssign(ctx context.Context, tx pgx.Tx, r Rule, ticketID int64, a Action) error {
	var cur, project *int64
	var subject string
	if err := tx.QueryRow(ctx, `SELECT assignee_id, project_id, subject FROM tickets WHERE id=$1 FOR UPDATE`, ticketID).Scan(&cur, &project, &subject); err != nil {
		return err
	}
	if cur != nil {
		return nil
	}
	if a.Type == "assign_team" {
		teamID, _ := strconv.ParseInt(a.Value, 10, 64)
		who, name, err := teamRoundRobin(ctx, tx, teamID, ticketID)
		if err != nil || who == 0 {
			return err
		}
		return ruleAssigned(ctx, tx, r, ticketID, subject, who, name)
	}
	candidates := personIDs(a.Value)
	if a.Type == "assign_round_robin" {
		// Start after whoever this rule assigned last (row locked: one turn per ticket).
		var last *int64
		if err := tx.QueryRow(ctx, `SELECT rr_last FROM automation_rules WHERE id=$1 FOR UPDATE`, r.ID).Scan(&last); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if last != nil {
			if i := slices.Index(candidates, *last); i >= 0 {
				candidates = append(candidates[i+1:], candidates[:i+1]...)
			}
		}
	}
	for _, who := range candidates {
		if a.Type == "assign_round_robin" {
			var away bool
			if err := tx.QueryRow(ctx, `SELECT `+auth.AwaySQL+` FROM users u WHERE u.id=$1`, who).Scan(&away); err == nil && away {
				continue // away: their turn passes to the next person
			}
		}
		name, err := auth.Assignee(ctx, tx, who, access.Tickets, project)
		var he *httpx.Error
		if errors.As(err, &he) {
			continue // not eligible: try the next person
		}
		if err != nil {
			return err
		}
		if a.Type == "assign_round_robin" && r.ID != 0 {
			if _, err := tx.Exec(ctx, `UPDATE automation_rules SET rr_last=$2 WHERE id=$1`, r.ID, who); err != nil {
				return err
			}
		}
		return ruleAssigned(ctx, tx, r, ticketID, subject, who, name)
	}
	return nil
}

// ruleAssigned records a rule's assignment and tells the person.
func ruleAssigned(ctx context.Context, tx pgx.Tx, r Rule, ticketID int64, subject string, who int64, name string) error {
	if _, err := tx.Exec(ctx, `UPDATE tickets SET assignee_id=$2 WHERE id=$1`, ticketID, who); err != nil {
		return err
	}
	if err := activity.Record(ctx, tx, "ticket", ticketID, "updated", map[string]any{"assignee": name, "by_rule": r.Name}); err != nil {
		return err
	}
	if subject == "" {
		subject = "(no subject)"
	}
	return notify.Send(ctx, tx, who, 0, "ticket_assigned", fmt.Sprintf("#%d %s", ticketID, subject),
		fmt.Sprintf("A ticket was assigned to you by the rule “%s”.", r.Name), fmt.Sprintf("/tickets/%d", ticketID))
}
