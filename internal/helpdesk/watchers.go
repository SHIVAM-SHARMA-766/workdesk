package helpdesk

import (
	"context"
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
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/mention"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// MaxWatchers caps the people following one ticket.
const MaxWatchers = 50

// Watcher is a person told about a ticket's replies, notes, status and
// assignment without owning it.
type Watcher struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	AddedBy   string    `json:"added_by"` // "" when they chose to watch
	CreatedAt time.Time `json:"created_at"`
}

func watchers(ctx context.Context, q interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}, ticketID int64) ([]Watcher, error) {
	rows, err := q.Query(ctx, `SELECT u.id, coalesce(nullif(u.name, ''), u.email), u.email,
		CASE WHEN w.added_by IS NULL OR w.added_by = w.user_id THEN '' ELSE coalesce((SELECT coalesce(nullif(b.name, ''), b.email) FROM users b WHERE b.id = w.added_by), '') END,
		w.created_at
		FROM ticket_watchers w JOIN users u ON u.id = w.user_id
		WHERE w.ticket_id = $1 ORDER BY w.created_at, u.id`, ticketID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Watcher, error) {
		var w Watcher
		err := r.Scan(&w.ID, &w.Name, &w.Email, &w.AddedBy, &w.CreatedAt)
		return w, err
	})
}

// Watch adds userID to the ticket's watchers (the caller, or a teammate who
// can see the ticket). Adding someone already watching is a no-op.
func (s *Service) Watch(ctx context.Context, ticketID, userID int64) ([]Watcher, error) {
	me := access.User(ctx)
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var project *int64
		var into *int64
		if err := tx.QueryRow(ctx, `SELECT project_id, merged_into_id FROM tickets WHERE id=$1 FOR UPDATE`, ticketID).Scan(&project, &into); err != nil {
			return err
		}
		if into != nil {
			return &ErrMerged{Into: *into}
		}
		// Viewers can watch; people outside the ticket's project cannot.
		name, err := auth.CanSee(ctx, tx, userID, access.Tickets, project)
		if err != nil {
			return err
		}
		var n int
		var already bool
		if err := tx.QueryRow(ctx, `SELECT count(*), coalesce(bool_or(user_id = $2), false) FROM ticket_watchers WHERE ticket_id=$1`, ticketID, userID).Scan(&n, &already); err != nil {
			return err
		}
		if already {
			return nil
		}
		if n >= MaxWatchers {
			return badRequestf("A ticket can have at most %d watchers.", MaxWatchers)
		}
		var by *int64
		if me != 0 {
			by = &me
		}
		if _, err := tx.Exec(ctx, `INSERT INTO ticket_watchers (ticket_id, user_id, added_by) VALUES ($1, $2, $3)`, ticketID, userID, by); err != nil {
			return err
		}
		if userID != me && me != 0 {
			title, err := ticketTitle(ctx, tx, ticketID)
			if err != nil {
				return err
			}
			if err := notify.Send(ctx, tx, userID, me, "ticket_watch", title, "Added you as a watcher.", fmt.Sprintf("/tickets/%d", ticketID)); err != nil {
				return err
			}
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "watcher_added", map[string]any{"user": name, "user_id": userID, "self": userID == me})
	})
	if err != nil {
		return nil, err
	}
	return watchers(ctx, s.DB, ticketID)
}

// Unwatch removes userID from the ticket's watchers.
func (s *Service) Unwatch(ctx context.Context, ticketID, userID int64) ([]Watcher, error) {
	me := access.User(ctx)
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var name string
		err := tx.QueryRow(ctx, `DELETE FROM ticket_watchers w USING users u WHERE w.ticket_id=$1 AND w.user_id=$2 AND u.id = w.user_id
			RETURNING coalesce(nullif(u.name, ''), u.email)`, ticketID, userID).Scan(&name)
		if errors.Is(err, pgx.ErrNoRows) {
			// Not watching: make sure the ticket exists, then it is a no-op.
			return tx.QueryRow(ctx, `SELECT id FROM tickets WHERE id=$1`, ticketID).Scan(new(int64))
		}
		if err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, "watcher_removed", map[string]any{"user": name, "user_id": userID, "self": userID == me})
	})
	if err != nil {
		return nil, err
	}
	return watchers(ctx, s.DB, ticketID)
}

func ticketTitle(ctx context.Context, tx pgx.Tx, ticketID int64) (string, error) {
	var subject string
	if err := tx.QueryRow(ctx, `SELECT subject FROM tickets WHERE id=$1`, ticketID).Scan(&subject); err != nil {
		return "", err
	}
	if subject == "" {
		subject = "(no subject)"
	}
	return fmt.Sprintf("#%d %s", ticketID, subject), nil
}

var statusWords = map[string]string{"new": "New", "open": "Open", "pending": "Waiting on them", "snoozed": "Snoozed", "resolved": "Resolved", "closed": "Closed", "spam": "Spam"}

// statusWord names a status value, custom ones by their name.
func statusWord(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, key string) string {
	if w, ok := statusWords[key]; ok {
		return w
	}
	if id, ok := customStatusID(key); ok {
		var name string
		if q.QueryRow(ctx, `SELECT name FROM ticket_statuses WHERE id=$1`, id).Scan(&name) == nil {
			return name
		}
	}
	return "a deleted status"
}

// notifyWatchers tells the ticket's watchers what just happened: one
// notification per person per action, leaving out what they already heard
// another way (the owner hears of customer replies, a mentioned person of
// the note, the new owner of the assignment) and the person who did it.
// who names the sender of a customer reply or a forward's answer, or the
// addresses a forward went to.
func notifyWatchers(ctx context.Context, tx pgx.Tx, ticketID int64, evs []Event, who string) error {
	if len(evs) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `SELECT user_id FROM ticket_watchers WHERE ticket_id=$1`, ticketID)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil || len(ids) == 0 {
		return err
	}
	var project, assignee *int64
	var subject string
	var automated bool
	if err := tx.QueryRow(ctx, `SELECT project_id, assignee_id, subject, automated FROM tickets WHERE id=$1`, ticketID).Scan(&project, &assignee, &subject, &automated); err != nil {
		return err
	}
	type part struct {
		text string
		skip []int64
	}
	var parts []part
	// Notifications show who acted beside the text, so a person's name is
	// left out of it; only a rule needs saying.
	did := func(verb string) string {
		if access.User(ctx) == 0 {
			return "An automation rule " + verb
		}
		return strings.ToUpper(verb[:1]) + verb[1:]
	}
	for _, ev := range evs {
		switch ev.Type {
		case "customer_replied":
			customer := who
			if customer == "" {
				customer = "The customer"
			}
			p := part{text: customer + " replied."}
			if assignee != nil {
				p.skip = []int64{*assignee}
			}
			parts = append(parts, p)
		case "forwarded":
			parts = append(parts, part{text: did("forwarded it to " + who + ".")})
		case "forward_replied":
			p := part{text: who + " answered the forward."}
			if assignee != nil {
				p.skip = []int64{*assignee}
			}
			parts = append(parts, p)
		case "agent_replied":
			parts = append(parts, part{text: did("replied to the customer.")})
		case "note_added":
			var body string
			if err := tx.QueryRow(ctx, `SELECT text_body FROM messages WHERE ticket_id=$1 AND direction='note' ORDER BY id DESC LIMIT 1`, ticketID).Scan(&body); err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			parts = append(parts, part{text: did("added a note: “" + mention.Snippet(body, 160) + "”"), skip: mention.IDs(body)})
		case "status":
			if ev.To == "spam" {
				parts = append(parts, part{text: did("marked it as spam.")})
				continue
			}
			parts = append(parts, part{text: fmt.Sprintf("Status: %s → %s.", statusWord(ctx, tx, ev.From), statusWord(ctx, tx, ev.To))})
		case "assignee":
			if ev.To == "" || ev.To == "0" { // idStr writes "nobody" as 0
				parts = append(parts, part{text: "Nobody owns it now."})
				continue
			}
			uid, _ := strconv.ParseInt(ev.To, 10, 64)
			var owner string
			if err := tx.QueryRow(ctx, `SELECT coalesce(nullif(name, ''), email) FROM users WHERE id=$1`, uid).Scan(&owner); err != nil {
				return err
			}
			parts = append(parts, part{text: "Assigned to " + owner + ".", skip: []int64{uid}})
		}
	}
	if len(parts) == 0 {
		return nil
	}
	if subject == "" {
		subject = "(no subject)"
	}
	title := fmt.Sprintf("#%d %s", ticketID, subject)
	href := fmt.Sprintf("/tickets/%d", ticketID)
	actor := access.User(ctx)
	for _, uid := range ids {
		var lines []string
		for _, p := range parts {
			if !slices.Contains(p.skip, uid) {
				lines = append(lines, p.text)
			}
		}
		if len(lines) == 0 || uid == actor {
			continue
		}
		// Someone who lost access to the ticket's project hears nothing.
		if _, err := auth.CanSee(ctx, tx, uid, access.Tickets, project); err != nil {
			if errors.As(err, new(*httpx.Error)) {
				continue
			}
			return err
		}
		if err := notify.Send(ctx, tx, uid, actor, "ticket_watch", title, strings.Join(lines, " "), href); err != nil {
			return err
		}
	}
	return nil
}

// --- HTTP ---

func (h *Handler) watch(on, self bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := pathID(r, "id")
		if err != nil {
			fail(w, r, err)
			return
		}
		uid := access.User(r.Context())
		if !self {
			if uid, err = pathID(r, "uid"); err != nil {
				fail(w, r, err)
				return
			}
		}
		var ws []Watcher
		if on {
			ws, err = h.Svc.Watch(r.Context(), id, uid)
		} else {
			ws, err = h.Svc.Unwatch(r.Context(), id, uid)
		}
		if err != nil {
			fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, map[string]any{"items": ws})
	}
}
