package notify

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Querier is satisfied by a pool or a transaction.
type Querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// Load returns the events with the workspace's own defaults and locks laid
// over the built-in ones.
func Load(ctx context.Context, db Querier) ([]Event, error) {
	rows, err := db.Query(ctx, `SELECT event, app, email, app_locked, email_locked FROM notify_rules`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := append([]Event(nil), Events...)
	for rows.Next() {
		var r Event
		if err := rows.Scan(&r.Key, &r.App, &r.Email, &r.AppLocked, &r.EmailLocked); err != nil {
			return nil, err
		}
		for i := range out {
			if out[i].Key == r.Key {
				out[i].App, out[i].Email, out[i].AppLocked, out[i].EmailLocked = r.App, r.Email, r.AppLocked, r.EmailLocked
			}
		}
	}
	return out, rows.Err()
}

// MergePrefs lays a change over someone's stored choices and keeps only what
// differs from the workspace default, so the rest follows it. A choice the
// workspace has locked cannot be changed; repeating the locked answer is fine.
func MergePrefs(events []Event, stored, change map[string]map[string]bool) (map[string]map[string]bool, error) {
	out := map[string]map[string]bool{}
	for k, v := range stored {
		out[k] = map[string]bool{}
		for ch, on := range v {
			out[k][ch] = on
		}
	}
	for k, v := range change {
		var ev *Event
		for i := range events {
			if events[i].Key == k {
				ev = &events[i]
			}
		}
		if ev == nil {
			return nil, httpx.NewError(http.StatusBadRequest, "invalid_prefs", "Unknown notification "+k+".")
		}
		for ch, on := range v {
			def, locked := ev.App, ev.AppLocked
			switch ch {
			case "app":
			case "email":
				def, locked = ev.Email, ev.EmailLocked
			default:
				return nil, httpx.NewError(http.StatusBadRequest, "invalid_prefs", "Unknown channel "+ch+".")
			}
			switch {
			case locked && on != def:
				return nil, httpx.NewError(http.StatusConflict, "locked", "“"+ev.Label+"” is set for everyone by an admin.")
			case locked:
				// Someone's earlier choice waits under the lock.
			case on == def:
				delete(out[k], ch)
			default:
				if out[k] == nil {
					out[k] = map[string]bool{}
				}
				out[k][ch] = on
			}
		}
		if len(out[k]) == 0 {
			delete(out, k)
		}
	}
	return out, nil
}

// Rule is one row of Settings → Notifications.
type Rule struct {
	Event
	// Builtin is what the event does before anyone changes it.
	Builtin struct {
		App   bool `json:"app"`
		Email bool `json:"email"`
	} `json:"builtin"`
	// Own are active people whose own choice differs from the default (and
	// counts: the channel is not locked).
	Own []string `json:"own"`
}

type person struct {
	name    string
	emailOn bool
	prefs   map[string]map[string]bool
}

func (h *Handler) workspace(w http.ResponseWriter, r *http.Request) {
	if !h.admin(w, r) {
		return
	}
	ctx := r.Context()
	events, err := Load(ctx, h.DB)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	rows, err := h.DB.Query(ctx, `SELECT coalesce(nullif(name, ''), email), notify_email, notify_prefs
		FROM users WHERE status = 'active' ORDER BY lower(coalesce(nullif(name, ''), email))`)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	folk, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (p person, err error) {
		err = row.Scan(&p.name, &p.emailOn, &p.prefs)
		return
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	emailOff := []string{}
	for _, p := range folk {
		if !p.emailOn {
			emailOff = append(emailOff, p.name)
		}
	}
	items := make([]Rule, len(events))
	for i, e := range events {
		items[i] = Rule{Event: e, Own: []string{}}
		items[i].Builtin.App, items[i].Builtin.Email = Events[i].App, Events[i].Email
		for _, p := range folk {
			app, hasApp := p.prefs[e.Key]["app"]
			email, hasEmail := p.prefs[e.Key]["email"]
			if (hasApp && !e.AppLocked && app != e.App) || (hasEmail && !e.EmailLocked && email != e.Email) {
				items[i].Own = append(items[i].Own, p.name)
			}
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items, "email_off": emailOff})
}

type rulePatch struct {
	App         *bool `json:"app"`
	Email       *bool `json:"email"`
	AppLocked   *bool `json:"app_locked"`
	EmailLocked *bool `json:"email_locked"`
}

func state(on, locked bool) string {
	s := "off"
	if on {
		s = "on"
	}
	if locked {
		return s + " for everyone"
	}
	return s + " by default"
}

// setRule changes one event; what is left out stays as it is.
func (h *Handler) setRule(w http.ResponseWriter, r *http.Request) {
	if !h.admin(w, r) {
		return
	}
	var in rulePatch
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil {
		httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_json", "The request body is not valid JSON."))
		return
	}
	ctx, key := r.Context(), r.PathValue("event")
	err := pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error {
		// One change at a time, so two admins on two switches both count.
		if _, err := tx.Exec(ctx, `LOCK TABLE notify_rules IN SHARE ROW EXCLUSIVE MODE`); err != nil {
			return err
		}
		events, err := Load(ctx, tx)
		if err != nil {
			return err
		}
		var e *Event
		for i := range events {
			if events[i].Key == key {
				e = &events[i]
			}
		}
		if e == nil {
			return httpx.ErrNotFound
		}
		was := *e
		for _, f := range []struct{ to, from *bool }{{&e.App, in.App}, {&e.Email, in.Email}, {&e.AppLocked, in.AppLocked}, {&e.EmailLocked, in.EmailLocked}} {
			if f.from != nil {
				*f.to = *f.from
			}
		}
		if e.App == was.App && e.Email == was.Email && e.AppLocked == was.AppLocked && e.EmailLocked == was.EmailLocked {
			return nil
		}
		if _, err := tx.Exec(ctx, `INSERT INTO notify_rules (event, app, email, app_locked, email_locked) VALUES ($1,$2,$3,$4,$5)
			ON CONFLICT (event) DO UPDATE SET app=$2, email=$3, app_locked=$4, email_locked=$5, updated_at=now()`,
			key, e.App, e.Email, e.AppLocked, e.EmailLocked); err != nil {
			return err
		}
		d := map[string]any{"key": "notifications", "name": "Notifications: " + e.Label}
		if a, b := state(was.App, was.AppLocked), state(e.App, e.AppLocked); a != b {
			d["in_app"] = a + " → " + b
		}
		if a, b := state(was.Email, was.EmailLocked), state(e.Email, e.EmailLocked); a != b {
			d["email"] = a + " → " + b
		}
		return activity.Record(ctx, tx, "settings", 0, "updated", d)
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.workspace(w, r)
}

// resetRules goes back to the built-in defaults. People's own choices stay.
func (h *Handler) resetRules(w http.ResponseWriter, r *http.Request) {
	if !h.admin(w, r) {
		return
	}
	ctx := r.Context()
	err := pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM notify_rules`)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		return activity.Record(ctx, tx, "settings", 0, "updated", map[string]any{"key": "notifications", "name": "Notifications: back to the original defaults"})
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.workspace(w, r)
}

func (h *Handler) admin(w http.ResponseWriter, r *http.Request) bool {
	if h.IsAdmin != nil && h.IsAdmin(r) {
		return true
	}
	httpx.Fail(w, r, httpx.NewError(http.StatusForbidden, "admin_only", "Only admins can do this."))
	return false
}
