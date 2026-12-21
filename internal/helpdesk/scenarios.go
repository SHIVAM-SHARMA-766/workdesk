package helpdesk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Scenarios are named sets of actions an agent runs on a ticket (or many)
// in one click: "Escalate to L2", "Close as duplicate". Shared ones are
// managed by admins; anyone who can work tickets keeps personal ones.

type Scenario struct {
	ID          int64      `json:"id"`
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Actions     []Action   `json:"actions"`
	Shared      bool       `json:"shared"`
	Mine        bool       `json:"mine"`     // personal, and the caller's
	CanEdit     bool       `json:"can_edit"` // shared + admin, or mine
	Uses        int64      `json:"uses"`
	LastUsedAt  *time.Time `json:"last_used_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

type ScenarioInput struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Actions     []Action `json:"actions"`
	Shared      bool     `json:"shared"`
}

var scenarioActions = map[string]bool{"set_status": true, "set_priority": true, "set_group": true, "set_project": true, "set_field": true,
	"add_tag": true, "remove_tag": true, "assign": true, "unassign": true, "assign_team": true, "add_note": true, "notify": true}

func (in *ScenarioInput) validate() error {
	in.Name = strings.TrimSpace(in.Name)
	in.Description = strings.TrimSpace(in.Description)
	if in.Name == "" || len([]rune(in.Name)) > 80 {
		return badRequest("Scenario name must be 1–80 characters.")
	}
	if len([]rune(in.Description)) > 300 {
		return badRequest("Description is limited to 300 characters.")
	}
	if len(in.Actions) == 0 || len(in.Actions) > 15 {
		return badRequest("A scenario needs 1–15 actions.")
	}
	seen := map[string]bool{}
	for i := range in.Actions {
		a := &in.Actions[i]
		if !scenarioActions[a.Type] {
			return badRequest("A scenario cannot " + strings.ReplaceAll(a.Type, "_", " ") + ".")
		}
		if err := a.check(); err != nil {
			return err
		}
		// One value per property: two statuses would just fight.
		single := a.Type == "set_status" || a.Type == "set_priority" || a.Type == "set_group" || a.Type == "set_project" ||
			a.Type == "assign" || a.Type == "unassign" || a.Type == "assign_team"
		key := a.Type
		if a.Type == "assign" || a.Type == "unassign" || a.Type == "assign_team" {
			key = "assign"
		}
		if single && seen[key] {
			return badRequest("Each property can be set once per scenario.")
		}
		seen[key] = true
	}
	return nil
}

func isAdmin(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) (bool, error) {
	var role string
	err := q.QueryRow(ctx, `SELECT role FROM users WHERE id=$1`, access.User(ctx)).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return role == "owner" || role == "admin", err
}

// managesScenarios: admins, and people whose role lets them change the
// shared scenarios.
func managesScenarios(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) (bool, error) {
	if access.From(ctx).Has(access.ManageScenarios) {
		return true, nil
	}
	return isAdmin(ctx, q)
}

const scenarioCols = `id, name, description, actions, owner_id, uses, last_used_at, updated_at`

func scanScenario(row pgx.Row, me int64, admin bool) (Scenario, error) {
	var sc Scenario
	var acts []byte
	var owner *int64
	err := row.Scan(&sc.ID, &sc.Name, &sc.Description, &acts, &owner, &sc.Uses, &sc.LastUsedAt, &sc.UpdatedAt)
	if err == nil {
		_ = json.Unmarshal(acts, &sc.Actions)
		sc.Shared = owner == nil
		sc.Mine = owner != nil && *owner == me
		sc.CanEdit = (sc.Shared && admin) || sc.Mine
	}
	return sc, err
}

// Scenarios lists the shared ones and the caller's own.
func (s *Service) Scenarios(ctx context.Context) ([]Scenario, error) {
	admin, err := managesScenarios(ctx, s.DB)
	if err != nil {
		return nil, err
	}
	me := access.User(ctx)
	rows, err := s.DB.Query(ctx, `SELECT `+scenarioCols+` FROM scenarios WHERE owner_id IS NULL OR owner_id = $1
		ORDER BY owner_id IS NOT NULL, lower(name), id`, me)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Scenario, error) { return scanScenario(r, me, admin) })
	if out == nil {
		out = []Scenario{}
	}
	return out, err
}

// scenario loads one the caller can see (404 otherwise).
func (s *Service) scenario(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, id int64) (Scenario, error) {
	admin, err := managesScenarios(ctx, q)
	if err != nil {
		return Scenario{}, err
	}
	me := access.User(ctx)
	sc, err := scanScenario(q.QueryRow(ctx, `SELECT `+scenarioCols+` FROM scenarios WHERE id=$1 AND (owner_id IS NULL OR owner_id = $2)`, id, me), me, admin)
	if errors.Is(err, pgx.ErrNoRows) {
		return sc, httpx.ErrNotFound
	}
	return sc, err
}

var errSharedAdmin = httpx.NewError(http.StatusForbidden, "forbidden", "Your role does not let you change shared scenarios. You can make a personal one.")

func (s *Service) SaveScenario(ctx context.Context, id int64, in ScenarioInput) (Scenario, error) {
	if err := in.validate(); err != nil {
		return Scenario{}, err
	}
	admin, err := managesScenarios(ctx, s.DB)
	if err != nil {
		return Scenario{}, err
	}
	if in.Shared && !admin {
		return Scenario{}, errSharedAdmin
	}
	if id != 0 {
		cur, err := s.scenario(ctx, s.DB, id)
		if err != nil {
			return Scenario{}, err
		}
		if !cur.CanEdit {
			return Scenario{}, errSharedAdmin
		}
	}
	me := access.User(ctx)
	var owner *int64
	if !in.Shared {
		owner = &me
	}
	acts, _ := json.Marshal(in.Actions)
	var row pgx.Row
	if id == 0 {
		row = s.DB.QueryRow(ctx, `INSERT INTO scenarios (name, description, actions, owner_id, created_by) VALUES ($1,$2,$3,$4,nullif($5::bigint,0))
			RETURNING `+scenarioCols, in.Name, in.Description, acts, owner, me)
	} else {
		row = s.DB.QueryRow(ctx, `UPDATE scenarios SET name=$2, description=$3, actions=$4, owner_id=$5, updated_at=now() WHERE id=$1
			RETURNING `+scenarioCols, id, in.Name, in.Description, acts, owner)
	}
	sc, err := scanScenario(row, me, admin)
	if err == nil {
		_ = activity.Record(ctx, s.DB, "scenario", sc.ID, map[bool]string{true: "created", false: "updated"}[id == 0], map[string]any{"name": sc.Name, "shared": in.Shared})
	}
	return sc, err
}

func (s *Service) DeleteScenario(ctx context.Context, id int64) error {
	cur, err := s.scenario(ctx, s.DB, id)
	if err != nil {
		return err
	}
	if !cur.CanEdit {
		return errSharedAdmin
	}
	if _, err = s.DB.Exec(ctx, `DELETE FROM scenarios WHERE id=$1`, id); err != nil {
		return err
	}
	_ = activity.Record(ctx, s.DB, "scenario", id, "deleted", map[string]any{"name": cur.Name, "shared": cur.Shared})
	return nil
}

// RunScenario applies a scenario to one ticket in one transaction, as the
// caller: the same checks as doing it by hand (access, required fields on
// resolve, customer emails on resolve), and update rules see the changes.
func (s *Service) RunScenario(ctx context.Context, ticketID, scenarioID int64) (*Ticket, error) {
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		sc, err := s.scenario(ctx, tx, scenarioID)
		if err != nil {
			return err
		}
		return s.runScenarioTx(ctx, tx, ticketID, sc)
	})
	if err != nil {
		return nil, err
	}
	t, err := scanTicket(s.DB.QueryRow(ctx, ticketSelect+` WHERE t.id=$1`, ticketID))
	return &t, err
}

func (s *Service) runScenarioTx(ctx context.Context, tx pgx.Tx, ticketID int64, sc Scenario) error {
	var trashed, archived bool
	if err := tx.QueryRow(ctx, `SELECT deleted_at IS NOT NULL, archived_at IS NOT NULL FROM tickets WHERE id=$1`, ticketID).Scan(&trashed, &archived); err != nil {
		return err
	}
	if trashed {
		return ErrTrashed // notes and tags too, not only the patch
	}
	if archived {
		return ErrArchived
	}
	var extra []Event
	if slices.ContainsFunc(sc.Actions, func(a Action) bool { return a.Type == "add_note" }) {
		extra = append(extra, Event{Type: "note_added"})
	}
	return withEvents(ctx, tx, ticketID, performerOf(ctx), extra, func() error {
		var p TicketPatch
		patched := false
		set := func(v string) *string { patched = true; return &v }
		id := func(v string) *int64 {
			n, _ := strconv.ParseInt(v, 10, 64)
			patched = true
			return &n
		}
		// Fields first, so a scenario that fills a required field and resolves works.
		for _, a := range sc.Actions {
			if a.Type == "set_field" {
				if err := ruleSetField(ctx, tx, ticketID, a.Value); err != nil {
					return err
				}
			}
		}
		for _, a := range sc.Actions {
			switch a.Type {
			case "set_status":
				p.Status = set(a.Value)
			case "set_priority":
				p.Priority = set(a.Value)
			case "set_group":
				p.GroupID = id(a.Value)
			case "set_project":
				p.ProjectID = id(a.Value)
			case "assign":
				if a.Value == "me" {
					me := access.User(ctx)
					p.AssigneeID, patched = &me, true
				} else {
					p.AssigneeID = id(a.Value)
				}
			case "unassign":
				p.AssigneeID = id("0")
			}
		}
		if patched {
			if err := s.updateTicketTx(ctx, tx, ticketID, p); err != nil {
				return err
			}
		}
		rule := Rule{Name: "Scenario · " + sc.Name}
		for _, a := range sc.Actions {
			var err error
			switch a.Type {
			case "add_tag", "remove_tag":
				tag, _ := strconv.ParseInt(a.Value, 10, 64)
				err = setTagTx(ctx, tx, ticketID, tag, a.Type == "add_tag")
			case "assign_team":
				err = ruleAssign(ctx, tx, rule, ticketID, a)
			case "add_note":
				vals, verr := ticketVals(ctx, tx, ticketID)
				if verr != nil {
					return verr
				}
				_, err = s.addNoteTx(ctx, tx, ticketID, fillTemplate(a.Text, vals))
			case "notify":
				err = ruleNotify(ctx, tx, rule, ticketID, a)
			}
			if err != nil {
				return fmt.Errorf("scenario %q action %s: %w", sc.Name, a.Type, err)
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE scenarios SET uses = uses + 1, last_used_at = now() WHERE id=$1`, sc.ID); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "scenario_applied", map[string]any{"scenario": sc.Name, "scenario_id": sc.ID})
	})
}

// BulkScenario runs a scenario on many tickets, each in its own transaction.
func (s *Service) BulkScenario(ctx context.Context, ids []int64, scenarioID int64) (BulkResult, error) {
	res := BulkResult{NeedsFields: []int64{}}
	if len(ids) == 0 || len(ids) > 500 {
		return res, badRequest("Pick 1–500 tickets.")
	}
	sc, err := s.scenario(ctx, s.DB, scenarioID)
	if err != nil {
		return res, err
	}
	for _, id := range ids {
		if lim, limited := access.LimitFor(ctx, access.Tickets); limited {
			var pid *int64
			if err := s.DB.QueryRow(ctx, `SELECT project_id FROM tickets WHERE id=$1`, id).Scan(&pid); err != nil || pid == nil || !slices.Contains(lim, *pid) {
				continue
			}
		}
		err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error { return s.runScenarioTx(ctx, tx, id, sc) })
		switch {
		case errors.Is(err, pgx.ErrNoRows), errors.Is(err, ErrTrashed), errors.Is(err, ErrArchived):
			continue
		case errors.As(err, new(*ErrRequiredFields)):
			res.NeedsFields = append(res.NeedsFields, id)
			continue
		case err != nil:
			return res, fmt.Errorf("ticket %d: %w", id, err)
		}
		res.Updated++
	}
	return res, nil
}

// --- HTTP ---

func (h *Handler) listScenarios(w http.ResponseWriter, r *http.Request) {
	list, err := h.Svc.Scenarios(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": list})
}

func (h *Handler) saveScenario(w http.ResponseWriter, r *http.Request) {
	var id int64
	if r.PathValue("id") != "" {
		var err error
		if id, err = pathID(r, "id"); err != nil {
			fail(w, r, err)
			return
		}
	}
	var in ScenarioInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	sc, err := h.Svc.SaveScenario(r.Context(), id, in)
	if err != nil {
		fail(w, r, err)
		return
	}
	status := http.StatusOK
	if id == 0 {
		status = http.StatusCreated
	}
	httpx.JSON(w, status, sc)
}

func (h *Handler) deleteScenario(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.DeleteScenario(r.Context(), id); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) runScenario(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	sid, err := pathID(r, "sid")
	if err != nil {
		fail(w, r, err)
		return
	}
	t, err := h.Svc.RunScenario(r.Context(), id, sid)
	if err != nil {
		if errors.Is(err, ErrInvalidPatch) {
			err = badRequest(err.Error())
		}
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, t)
}

func (h *Handler) bulkScenario(w http.ResponseWriter, r *http.Request) {
	var in struct {
		IDs        []int64 `json:"ids"`
		ScenarioID int64   `json:"scenario_id"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	res, err := h.Svc.BulkScenario(r.Context(), in.IDs, in.ScenarioID)
	if err != nil {
		if errors.Is(err, ErrInvalidPatch) {
			err = badRequest(err.Error())
		}
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}
