package helpdesk

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Custom statuses (migration 00034). Each one behaves like a built-in
// status (open or pending) for views, notices, reports and everything else
// that reads tickets.status; tickets.status_id names it, and a trigger
// keeps the two consistent. Wherever a status is given as a value (ticket
// changes, list filters, rules, scenarios) a custom one is written "s<id>".

// MaxStatuses caps the custom statuses of a workspace.
const MaxStatuses = 30

// TicketStatus is one custom status.
type TicketStatus struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Base     string `json:"base"`  // open or pending: how it behaves
	Color    string `json:"color"` // #rrggbb
	SLA      string `json:"sla"`   // base (follow the built-in status), pause or run
	Position int    `json:"position"`
	Tickets  int    `json:"tickets"` // tickets in it now
}

// StatusInput creates or changes a status; nil keeps the current value.
type StatusInput struct {
	Name  *string `json:"name"`
	Base  *string `json:"base"`
	Color *string `json:"color"`
	SLA   *string `json:"sla"`
}

// builtinStatusNames cannot be reused: a custom "Open" would be ambiguous.
var builtinStatusNames = map[string]bool{"new": true, "open": true, "pending": true, "waiting on them": true, "snoozed": true,
	"resolved": true, "closed": true, "spam": true}

const statusCols = `cs.id, cs.name, cs.base, cs.color, cs.sla, cs.position, (SELECT count(*) FROM tickets t WHERE t.status_id = cs.id)::int`

func scanStatus(row pgx.Row) (TicketStatus, error) {
	var s TicketStatus
	err := row.Scan(&s.ID, &s.Name, &s.Base, &s.Color, &s.SLA, &s.Position, &s.Tickets)
	return s, err
}

// customStatusID reads "s<id>"; ok is false for anything else.
func customStatusID(key string) (int64, bool) {
	if !strings.HasPrefix(key, "s") {
		return 0, false
	}
	id, err := strconv.ParseInt(key[1:], 10, 64)
	return id, err == nil && id > 0
}

// statusKey is how a ticket's status is written as a value.
func statusKey(status string, statusID *int64) string {
	if statusID != nil {
		return "s" + strconv.FormatInt(*statusID, 10)
	}
	return status
}

// validStatusKey: a built-in status or the key of a custom one (existence
// is checked where it is used).
func validStatusKey(key string) bool {
	_, custom := customStatusID(key)
	return validStatus[key] || custom
}

// resolveStatus turns a status value into the built-in status and the
// custom status id (nil for a built-in one).
func resolveStatus(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, key string) (string, *int64, error) {
	if validStatus[key] {
		return key, nil, nil
	}
	id, ok := customStatusID(key)
	if !ok {
		return "", nil, badRequestf("Unknown status %q.", key)
	}
	var base string
	if err := q.QueryRow(ctx, `SELECT base FROM ticket_statuses WHERE id=$1`, id).Scan(&base); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil, badRequest("That status was deleted. Pick another one.")
		}
		return "", nil, err
	}
	return base, &id, nil
}

func (in *StatusInput) check(creating bool) error {
	if in.Name != nil {
		n := strings.Join(strings.Fields(*in.Name), " ")
		in.Name = &n
		switch {
		case n == "":
			return badRequest("Give the status a name.")
		case len([]rune(n)) > 40:
			return badRequest("Keep the name to 40 characters.")
		case builtinStatusNames[strings.ToLower(n)]:
			return badRequestf("%q is a built-in status. Pick another name.", n)
		}
	} else if creating {
		return badRequest("Give the status a name.")
	}
	if in.Base != nil && *in.Base != "open" && *in.Base != "pending" {
		return badRequest("A status behaves like Open or Waiting on them.")
	}
	if creating && in.Base == nil {
		return badRequest("Pick how the status behaves: like Open or like Waiting on them.")
	}
	if in.Color != nil && !hexColor.MatchString(*in.Color) {
		return badRequest("Pick a colour.")
	}
	if in.SLA != nil && *in.SLA != "base" && *in.SLA != "pause" && *in.SLA != "run" {
		return badRequest("The SLA timer follows the status, pauses or keeps running.")
	}
	return nil
}

func statusErr(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return httpx.NewError(http.StatusConflict, "duplicate", "A status with that name exists.")
	}
	return err
}

// Statuses lists the custom statuses in their order.
func (s *Service) Statuses(ctx context.Context) ([]TicketStatus, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+statusCols+` FROM ticket_statuses cs ORDER BY cs.base DESC, cs.position, cs.id`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (TicketStatus, error) { return scanStatus(r) })
	if out == nil {
		out = []TicketStatus{}
	}
	return out, err
}

func (s *Service) Status(ctx context.Context, id int64) (TicketStatus, error) {
	return scanStatus(s.DB.QueryRow(ctx, `SELECT `+statusCols+` FROM ticket_statuses cs WHERE cs.id=$1`, id))
}

// CreateStatus adds a status at the end of its kind.
func (s *Service) CreateStatus(ctx context.Context, in StatusInput) (TicketStatus, error) {
	if err := in.check(true); err != nil {
		return TicketStatus{}, err
	}
	color, sla := "#64748b", "base"
	if in.Color != nil {
		color = *in.Color
	}
	if in.SLA != nil {
		sla = *in.SLA
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM ticket_statuses`).Scan(&n); err != nil {
			return err
		}
		if n >= MaxStatuses {
			return badRequestf("A workspace can have at most %d custom statuses.", MaxStatuses)
		}
		if err := tx.QueryRow(ctx, `INSERT INTO ticket_statuses (name, base, color, sla, position)
			VALUES ($1, $2, $3, $4, coalesce((SELECT max(position) + 1 FROM ticket_statuses WHERE base = $2), 0)) RETURNING id`,
			*in.Name, *in.Base, color, sla).Scan(&id); err != nil {
			return statusErr(err)
		}
		return activity.Record(ctx, tx, "ticket_status", id, "created", map[string]any{"name": *in.Name, "base": *in.Base, "sla": sla})
	})
	if err != nil {
		return TicketStatus{}, err
	}
	return s.Status(ctx, id)
}

// UpdateStatus changes a status. A new behaviour moves its tickets to the
// new built-in status, and a new behaviour or SLA rule re-times them.
func (s *Service) UpdateStatus(ctx context.Context, id int64, in StatusInput) (TicketStatus, error) {
	if err := in.check(false); err != nil {
		return TicketStatus{}, err
	}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var cur TicketStatus
		if err := tx.QueryRow(ctx, `SELECT name, base, sla FROM ticket_statuses WHERE id=$1 FOR UPDATE`, id).Scan(&cur.Name, &cur.Base, &cur.SLA); err != nil {
			return err
		}
		var name string
		if err := tx.QueryRow(ctx, `UPDATE ticket_statuses SET name=coalesce($2, name), base=coalesce($3, base), color=coalesce($4, color),
			sla=coalesce($5, sla), position = CASE WHEN $3::text IS NOT NULL AND $3 <> base
			  THEN coalesce((SELECT max(position) + 1 FROM ticket_statuses WHERE base = $3), 0) ELSE position END
			WHERE id=$1 RETURNING name`, id, in.Name, in.Base, in.Color, in.SLA).Scan(&name); err != nil {
			return statusErr(err)
		}
		changed := changedKeys(map[string]bool{"name": in.Name != nil && *in.Name != cur.Name, "base": in.Base != nil && *in.Base != cur.Base,
			"color": in.Color != nil, "sla": in.SLA != nil && *in.SLA != cur.SLA})
		if (in.Base != nil && *in.Base != cur.Base) || (in.SLA != nil && *in.SLA != cur.SLA) {
			rows, err := tx.Query(ctx, `SELECT id, status FROM tickets WHERE status_id=$1`, id)
			if err != nil {
				return err
			}
			type moved struct {
				id     int64
				before string
			}
			list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (moved, error) {
				var m moved
				return m, r.Scan(&m.id, &m.before)
			})
			if err != nil {
				return err
			}
			for _, m := range list {
				after := m.before
				if in.Base != nil {
					after = *in.Base
				}
				if _, err := tx.Exec(ctx, `UPDATE tickets SET status=$2, updated_at=now() WHERE id=$1`, m.id, after); err != nil {
					return err
				}
				if err := slaTransition(ctx, tx, m.id, m.before, after, s.now()); err != nil {
					return err
				}
			}
		}
		return activity.Record(ctx, tx, "ticket_status", id, "updated", map[string]any{"name": name, "changed": changed})
	})
	if err != nil {
		return TicketStatus{}, err
	}
	return s.Status(ctx, id)
}

// MoveStatus swaps a status with its neighbour among those of its kind.
func (s *Service) MoveStatus(ctx context.Context, id int64, dir int) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM ticket_statuses WHERE base = (SELECT base FROM ticket_statuses WHERE id=$1)
			ORDER BY position, id FOR UPDATE`, id)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
		if err != nil {
			return err
		}
		i := -1
		for k, x := range ids {
			if x == id {
				i = k
			}
		}
		if i < 0 {
			return pgx.ErrNoRows
		}
		j := i + dir
		if j < 0 || j >= len(ids) {
			return nil
		}
		ids[i], ids[j] = ids[j], ids[i]
		for k, x := range ids {
			if _, err := tx.Exec(ctx, `UPDATE ticket_statuses SET position=$2 WHERE id=$1`, x, k); err != nil {
				return err
			}
		}
		return nil
	})
}

// DeleteStatus removes a status; its tickets keep the built-in status it
// behaved like (and are re-timed if its SLA rule differed).
func (s *Service) DeleteStatus(ctx context.Context, id int64) (int, error) {
	var n int
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var name, sla string
		if err := tx.QueryRow(ctx, `SELECT name, sla FROM ticket_statuses WHERE id=$1 FOR UPDATE`, id).Scan(&name, &sla); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id, status FROM tickets WHERE status_id=$1`, id)
		if err != nil {
			return err
		}
		type held struct {
			id     int64
			status string
		}
		list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (held, error) {
			var h held
			return h, r.Scan(&h.id, &h.status)
		})
		if err != nil {
			return err
		}
		n = len(list)
		if _, err := tx.Exec(ctx, `DELETE FROM ticket_statuses WHERE id=$1`, id); err != nil {
			return err
		}
		if sla != "base" {
			for _, h := range list {
				if err := slaTransition(ctx, tx, h.id, h.status, h.status, s.now()); err != nil {
					return err
				}
			}
		}
		return activity.Record(ctx, tx, "ticket_status", id, "deleted", map[string]any{"name": name, "tickets": n})
	})
	return n, err
}

// --- HTTP ---

func (h *Handler) listStatuses(w http.ResponseWriter, r *http.Request) {
	items, err := h.Svc.Statuses(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) getStatus(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	st, err := h.Svc.Status(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, st)
}

func (h *Handler) saveStatus(w http.ResponseWriter, r *http.Request) {
	var in StatusInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	var st TicketStatus
	var err error
	code := http.StatusOK
	if r.PathValue("id") == "" {
		st, err = h.Svc.CreateStatus(r.Context(), in)
		code = http.StatusCreated
	} else {
		var id int64
		if id, err = pathID(r, "id"); err == nil {
			st, err = h.Svc.UpdateStatus(r.Context(), id, in)
		}
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, code, st)
}

func (h *Handler) moveStatus(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in struct {
		Dir int `json:"dir"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	if in.Dir != -1 && in.Dir != 1 {
		fail(w, r, badRequest("dir is -1 or 1"))
		return
	}
	if err := h.Svc.MoveStatus(r.Context(), id, in.Dir); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) deleteStatus(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	n, err := h.Svc.DeleteStatus(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"tickets": n})
}
