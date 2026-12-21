package helpdesk

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Collision detection. An open ticket page reports every PresenceBeat
// whether its person is only reading or writing a reply, note or forward;
// everyone else on that ticket sees them, and the list shows who is in
// which ticket. Presence is kept in memory (one server process): after a
// restart it is back within one beat. A person who stops beating (tab
// closed, laptop asleep, network gone) drops out after PresenceTTL.
const (
	PresenceBeat = 15 * time.Second
	PresenceTTL  = 40 * time.Second
)

// Presence states, from least to most likely to collide.
var presenceStates = []string{"viewing", "noting", "forwarding", "replying"}

// Present is one other person on a ticket right now.
type Present struct {
	UserID int64     `json:"user_id"`
	Name   string    `json:"name"`
	State  string    `json:"state"` // viewing, noting, forwarding, replying
	Since  time.Time `json:"since"` // when they started this state
}

type presenceEntry struct {
	Present
	seen time.Time
}

// presenceHub: ticket → user → entry. The zero value is ready to use.
type presenceHub struct {
	mu sync.Mutex
	m  map[int64]map[int64]*presenceEntry
}

// beat records u on ticket and returns the others there, longest first.
func (h *presenceHub) beat(ticket int64, u Present, now time.Time) []Present {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.m == nil {
		h.m = map[int64]map[int64]*presenceEntry{}
	}
	h.prune(now)
	on := h.m[ticket]
	if on == nil {
		on = map[int64]*presenceEntry{}
		h.m[ticket] = on
	}
	e := on[u.UserID]
	if e == nil || e.State != u.State {
		e = &presenceEntry{Present: Present{UserID: u.UserID, Name: u.Name, State: u.State, Since: now}}
		on[u.UserID] = e
	}
	e.Name, e.seen = u.Name, now
	return h.others(ticket, u.UserID)
}

// leave removes u from ticket at once (page closed or moved on).
func (h *presenceHub) leave(ticket, user int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if on := h.m[ticket]; on != nil {
		delete(on, user)
		if len(on) == 0 {
			delete(h.m, ticket)
		}
	}
}

// on returns, for each listed ticket, the people there other than me.
func (h *presenceHub) on(tickets []int64, me int64, now time.Time) map[int64][]Present {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.prune(now)
	out := map[int64][]Present{}
	for _, t := range tickets {
		if ps := h.others(t, me); len(ps) > 0 {
			out[t] = ps
		}
	}
	return out
}

func (h *presenceHub) others(ticket, me int64) []Present {
	var out []Present
	for uid, e := range h.m[ticket] {
		if uid != me {
			out = append(out, e.Present)
		}
	}
	// Writers first, then by who came first.
	slices.SortFunc(out, func(a, b Present) int {
		if d := slices.Index(presenceStates, b.State) - slices.Index(presenceStates, a.State); d != 0 {
			return d
		}
		if c := a.Since.Compare(b.Since); c != 0 {
			return c
		}
		return int(a.UserID - b.UserID)
	})
	return out
}

func (h *presenceHub) prune(now time.Time) {
	for t, on := range h.m {
		for u, e := range on {
			if now.Sub(e.seen) > PresenceTTL {
				delete(on, u)
			}
		}
		if len(on) == 0 {
			delete(h.m, t)
		}
	}
}

// PresenceReply answers a beat: who else is here, and how far the ticket
// has moved, so the page can reload when someone else changed it.
type PresenceReply struct {
	Others        []Present `json:"others"`
	LastMessageID int64     `json:"last_message_id"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// Beat records the caller on a ticket they can see (the gate has checked
// the project). Viewers can only read, so they are always "viewing".
func (s *Service) Beat(ctx context.Context, ticketID int64, state string) (*PresenceReply, error) {
	if !slices.Contains(presenceStates, state) {
		return nil, badRequest("state must be viewing, replying, noting or forwarding")
	}
	me := access.User(ctx)
	var out PresenceReply
	var name, role string
	if err := s.DB.QueryRow(ctx, `SELECT t.updated_at, coalesce((SELECT max(m.id) FROM messages m WHERE m.ticket_id = t.id), 0),
		u.name, u.role FROM tickets t, (SELECT coalesce(nullif(name, ''), email) AS name, role FROM users WHERE id=$2) u
		WHERE t.id=$1`, ticketID, me).Scan(&out.UpdatedAt, &out.LastMessageID, &name, &role); err != nil {
		return nil, err
	}
	if role == auth.RoleViewer {
		state = "viewing"
	}
	out.Others = s.presence.beat(ticketID, Present{UserID: me, Name: name, State: state}, s.now())
	if out.Others == nil {
		out.Others = []Present{}
	}
	return &out, nil
}

// Leave takes the caller off a ticket.
func (s *Service) Leave(ctx context.Context, ticketID int64) {
	s.presence.leave(ticketID, access.User(ctx))
}

// PresentOn fills Present on list rows for the caller.
func (s *Service) PresentOn(ctx context.Context, items []Ticket) {
	if len(items) == 0 {
		return
	}
	ids := make([]int64, len(items))
	for i, t := range items {
		ids[i] = t.ID
	}
	on := s.presence.on(ids, access.User(ctx), s.now())
	for i := range items {
		items[i].Present = on[items[i].ID]
	}
}

// ErrTicketChanged: someone else wrote on the ticket after the reply was
// started. The client shows what is new and can send with the newest id.
type ErrTicketChanged struct{ Newer []NewerMessage }

// NewerMessage is one message the sender has not seen.
type NewerMessage struct {
	ID        int64     `json:"id"`
	Direction string    `json:"direction"`
	Who       string    `json:"who"`
	At        time.Time `json:"at"`
}

func (e *ErrTicketChanged) Error() string {
	n := e.Newer[len(e.Newer)-1]
	what := "replied"
	switch n.Direction {
	case "in":
		what = "wrote in"
	case "note":
		what = "added a note"
	}
	msg := fmt.Sprintf("%s %s while you were writing.", n.Who, what)
	if len(e.Newer) > 1 {
		msg = fmt.Sprintf("%d new messages arrived while you were writing; the latest: %s", len(e.Newer), msg)
	}
	return msg + " Read it, then send again."
}

// checkSeen refuses a reply when the ticket has messages newer than seen
// written by someone other than the sender (customer mail, a teammate's
// reply or note). seen 0 skips the check (API clients, older pages).
func (s *Service) checkSeen(ctx context.Context, ticketID, seen int64) error {
	if seen <= 0 {
		return nil
	}
	rows, err := s.DB.Query(ctx, `SELECT m.id, m.direction,
		CASE WHEN m.author_id IS NOT NULL THEN coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = m.author_id), 'A teammate')
		     WHEN m.direction = 'in' THEN coalesce(nullif(m.from_name, ''), m.from_email)
		     ELSE 'A teammate' END, m.sent_at
		FROM messages m WHERE m.ticket_id=$1 AND m.id > $2 AND m.author_id IS DISTINCT FROM $3
		  AND m.kind NOT IN ('bounce','notice')
		  AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.ticket_id = m.ticket_id AND o.message_id = m.message_id
			AND lower(o.from_email) = lower(m.from_email) AND o.id <= $2) -- a copy of one already seen
		ORDER BY m.id LIMIT 20`, ticketID, seen, access.User(ctx))
	if err != nil {
		return err
	}
	newer, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (NewerMessage, error) {
		var n NewerMessage
		return n, r.Scan(&n.ID, &n.Direction, &n.Who, &n.At)
	})
	if err != nil {
		return err
	}
	if len(newer) > 0 {
		return &ErrTicketChanged{Newer: newer}
	}
	return nil
}

func (h *Handler) presence(on bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := pathID(r, "id")
		if err != nil {
			fail(w, r, err)
			return
		}
		if !on {
			h.Svc.Leave(r.Context(), id)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		var in struct {
			State string `json:"state"`
		}
		if err := httpx.Decode(w, r, &in); err != nil {
			fail(w, r, err)
			return
		}
		out, err := h.Svc.Beat(r.Context(), id, in.State)
		if err != nil {
			fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, out)
	}
}
