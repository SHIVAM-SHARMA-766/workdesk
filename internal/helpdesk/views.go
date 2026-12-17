package helpdesk

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// SavedView is a named ticket filter. It belongs to the person who made it
// ("My views") and can be shared with everyone or with chosen teams
// ("Shared views"). Counts are always the viewer's own (scope, "me").
type SavedView struct {
	ID         int64             `json:"id"`
	Name       string            `json:"name"`
	Params     map[string]string `json:"params"`
	Position   int               `json:"position"`
	CreatedAt  time.Time         `json:"created_at"`
	Count      int               `json:"count"` // tickets it matches right now, for the viewer
	OwnerID    int64             `json:"owner_id"`
	OwnerName  string            `json:"owner_name"`
	Visibility string            `json:"visibility"` // me | everyone | teams
	TeamIDs    []int64           `json:"team_ids"`
	Mine       bool              `json:"mine"`
	CanEdit    bool              `json:"can_edit"` // the owner, or an admin for a shared view
}

var viewParamKeys = map[string]bool{"view": true, "match": true, "mailbox": true, "q": true, "tag": true, "project": true, "group": true, "status": true, "priority": true, "from": true, "to": true, "unread": true, "sort": true, "projects": true, "groups": true, "category": true, "due": true, "assignee": true, "team": true,
	"company": true, "auto": true, "active_from": true, "active_to": true, "resolved_from": true, "resolved_to": true, "due_from": true, "due_to": true, "source": true}

const viewCols = `v.id, v.name, v.params, v.position, v.created_at, v.user_id, coalesce(nullif(u.name, ''), u.email), v.visibility,
	coalesce((SELECT array_agg(team_id ORDER BY team_id) FROM saved_view_teams t WHERE t.view_id = v.id), '{}')`

// visibleTo is the condition for views person $1 can see.
const visibleTo = `(v.user_id = $1 OR v.visibility = 'everyone'
	OR (v.visibility = 'teams' AND EXISTS (SELECT 1 FROM saved_view_teams st JOIN team_members tm ON tm.team_id = st.team_id
		WHERE st.view_id = v.id AND tm.user_id = $1)))`

func scanView(row pgx.Row, me int64, admin bool) (SavedView, error) {
	var v SavedView
	var params []byte
	err := row.Scan(&v.ID, &v.Name, &params, &v.Position, &v.CreatedAt, &v.OwnerID, &v.OwnerName, &v.Visibility, &v.TeamIDs)
	if err == nil {
		_ = json.Unmarshal(params, &v.Params)
		v.Mine = v.OwnerID == me
		v.CanEdit = v.Mine || (admin && v.Visibility != "me")
	}
	return v, err
}

func (s *Service) getView(ctx context.Context, id int64) (SavedView, error) {
	me := access.User(ctx)
	admin, err := isAdmin(ctx, s.DB)
	if err != nil {
		return SavedView{}, err
	}
	return scanView(s.DB.QueryRow(ctx, `SELECT `+viewCols+` FROM saved_views v JOIN users u ON u.id = v.user_id
		WHERE v.id = $2 AND `+visibleTo, me, id), me, admin)
}

// checkSharing: everyone needs an admin; teams must be ones the person is
// in (admins: any team).
func (s *Service) checkSharing(ctx context.Context, visibility string, teams []int64) ([]int64, error) {
	switch visibility {
	case "me":
		return nil, nil
	case "everyone", "teams":
	default:
		return nil, badRequest("Visible to must be only me, everyone or teams.")
	}
	admin, err := isAdmin(ctx, s.DB)
	if err != nil {
		return nil, err
	}
	if visibility == "everyone" {
		if !admin {
			return nil, httpx.NewError(http.StatusForbidden, "admin_only", "Only admins can share a view with everyone. Share it with your teams instead.")
		}
		return nil, nil
	}
	out := []int64{}
	for _, t := range teams {
		if !slices.Contains(out, t) {
			out = append(out, t)
		}
	}
	if len(out) == 0 {
		return nil, badRequest("Pick at least one team to share with.")
	}
	var ok int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM teams t WHERE t.id = ANY($1)
		AND ($2 OR EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.user_id = $3))`, out, admin, access.User(ctx)).Scan(&ok); err != nil {
		return nil, err
	}
	if ok != len(out) {
		return nil, badRequest("You can share a view only with teams you are in.")
	}
	return out, nil
}

func setViewTeams(ctx context.Context, tx pgx.Tx, id int64, visibility string, teams []int64) error {
	if _, err := tx.Exec(ctx, `DELETE FROM saved_view_teams WHERE view_id=$1`, id); err != nil {
		return err
	}
	if visibility != "teams" {
		return nil
	}
	_, err := tx.Exec(ctx, `INSERT INTO saved_view_teams (view_id, team_id) SELECT $1, unnest($2::bigint[])`, id, teams)
	return err
}

func (h *Handler) listViews(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	me := access.User(ctx)
	admin, err := isAdmin(ctx, h.Svc.DB)
	if err != nil {
		fail(w, r, err)
		return
	}
	// Mine in my order first, then the ones shared with me by name.
	rows, err := h.Svc.DB.Query(ctx, `SELECT `+viewCols+` FROM saved_views v JOIN users u ON u.id = v.user_id
		WHERE `+visibleTo+` ORDER BY (v.user_id <> $1), CASE WHEN v.user_id = $1 THEN v.position END, lower(v.name), v.id`, me)
	if err != nil {
		fail(w, r, err)
		return
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (SavedView, error) { return scanView(r, me, admin) })
	if err != nil {
		fail(w, r, err)
		return
	}
	if items == nil {
		items = []SavedView{}
	}
	for i := range items {
		if items[i].Count, err = h.Svc.CountTickets(ctx, filterFromValues(viewValues(items[i].Params))); err != nil {
			fail(w, r, err)
			return
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) getSavedView(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	v, err := h.Svc.getView(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	v.Count, _ = h.Svc.CountTickets(r.Context(), filterFromValues(viewValues(v.Params)))
	httpx.JSON(w, http.StatusOK, v)
}

func (h *Handler) createView(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name       string            `json:"name"`
		Params     map[string]string `json:"params"`
		Visibility string            `json:"visibility"`
		TeamIDs    []int64           `json:"team_ids"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	ctx := r.Context()
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len([]rune(in.Name)) > 60 {
		fail(w, r, badRequest("View name must be 1–60 characters."))
		return
	}
	if in.Visibility == "" {
		in.Visibility = "me"
	}
	teams, err := h.Svc.checkSharing(ctx, in.Visibility, in.TeamIDs)
	if err != nil {
		fail(w, r, err)
		return
	}
	params, _ := json.Marshal(cleanParams(in.Params))
	uid := access.User(ctx)
	if uid == 0 {
		fail(w, r, httpx.ErrUnauthorized)
		return
	}
	var id int64
	err = pgx.BeginFunc(ctx, h.Svc.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO saved_views (name, params, position, user_id, visibility)
			VALUES ($1, $2, coalesce((SELECT max(position) + 1 FROM saved_views WHERE user_id=$3), 0), $3, $4) RETURNING id`, in.Name, params, uid, in.Visibility).Scan(&id); err != nil {
			return err
		}
		if err := setViewTeams(ctx, tx, id, in.Visibility, teams); err != nil {
			return err
		}
		if in.Visibility != "me" {
			return activity.Record(ctx, tx, "saved_view", id, "shared", map[string]any{"name": in.Name, "visibility": in.Visibility, "teams": teams})
		}
		return nil
	})
	if err != nil {
		fail(w, r, err)
		return
	}
	v, err := h.Svc.getView(ctx, id)
	if err != nil {
		fail(w, r, err)
		return
	}
	v.Count, _ = h.Svc.CountTickets(ctx, filterFromValues(viewValues(v.Params)))
	httpx.JSON(w, http.StatusCreated, v)
}

func (h *Handler) deleteView(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	ctx := r.Context()
	v, err := h.Svc.getView(ctx, id)
	if err == nil && !v.CanEdit {
		err = httpx.NewError(http.StatusForbidden, "not_yours", "Only "+v.OwnerName+" or an admin can delete this shared view.")
	}
	if err == nil {
		err = pgx.BeginFunc(ctx, h.Svc.DB, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `DELETE FROM saved_views WHERE id=$1`, id); err != nil {
				return err
			}
			if v.Visibility != "me" {
				return activity.Record(ctx, tx, "saved_view", id, "deleted", map[string]any{"name": v.Name})
			}
			return nil
		})
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func viewValues(p map[string]string) url.Values {
	v := url.Values{}
	for k, x := range p {
		v.Set(k, x)
	}
	return v
}

func cleanParams(in map[string]string) map[string]string {
	clean := map[string]string{}
	for k, v := range in {
		if (viewParamKeys[k] || isFieldParam(k)) && v != "" && len(v) <= 200 {
			clean[k] = v
		}
	}
	return clean
}

// updateView renames a view, replaces its filters ("update view with the
// current filters"), moves it (own views only) or changes who sees it;
// fields left out stay as they are.
func (h *Handler) updateView(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in struct {
		Name       *string            `json:"name"`
		Params     *map[string]string `json:"params"`
		Position   *int               `json:"position"`
		Visibility *string            `json:"visibility"`
		TeamIDs    []int64            `json:"team_ids"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	ctx := r.Context()
	cur, err := h.Svc.getView(ctx, id)
	if err != nil {
		fail(w, r, err)
		return
	}
	if !cur.CanEdit {
		fail(w, r, httpx.NewError(http.StatusForbidden, "not_yours", "Only "+cur.OwnerName+" or an admin can change this shared view."))
		return
	}
	var name *string
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if n == "" || len([]rune(n)) > 60 {
			fail(w, r, badRequest("View name must be 1–60 characters."))
			return
		}
		name = &n
	}
	var params []byte
	if in.Params != nil {
		params, _ = json.Marshal(cleanParams(*in.Params))
	}
	if !cur.Mine {
		in.Position = nil // the order is the owner's
	}
	var teams []int64
	if in.Visibility != nil {
		if teams, err = h.Svc.checkSharing(ctx, *in.Visibility, in.TeamIDs); err != nil {
			fail(w, r, err)
			return
		}
	}
	err = pgx.BeginFunc(ctx, h.Svc.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE saved_views SET name=coalesce($2, name), params=coalesce($3::jsonb, params),
			position=coalesce($4, position), visibility=coalesce($5, visibility) WHERE id=$1`, id, name, params, in.Position, in.Visibility); err != nil {
			return err
		}
		if in.Visibility == nil {
			return nil
		}
		if err := setViewTeams(ctx, tx, id, *in.Visibility, teams); err != nil {
			return err
		}
		if *in.Visibility != cur.Visibility || (*in.Visibility == "teams" && !slices.Equal(teams, cur.TeamIDs)) {
			action := "shared"
			if *in.Visibility == "me" {
				action = "unshared"
			}
			return activity.Record(ctx, tx, "saved_view", id, action, map[string]any{"name": cur.Name, "visibility": *in.Visibility, "teams": teams})
		}
		return nil
	})
	if err != nil {
		fail(w, r, err)
		return
	}
	v, err := h.Svc.getView(ctx, id)
	if err != nil {
		fail(w, r, err)
		return
	}
	v.Count, _ = h.Svc.CountTickets(ctx, filterFromValues(viewValues(v.Params)))
	httpx.JSON(w, http.StatusOK, v)
}

// isFieldParam is a ticket-field filter key such as "f12".
func isFieldParam(k string) bool {
	if len(k) < 2 || len(k) > 12 || k[0] != 'f' {
		return false
	}
	_, err := strconv.ParseInt(k[1:], 10, 64)
	return err == nil
}
