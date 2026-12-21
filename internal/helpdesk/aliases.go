package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	netmail "net/mail"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Alias is another address that delivers into a mailbox (billing@, or a
// client's own support address forwarded here). Mail to it goes to its
// client, and its tickets are answered from it.
type Alias struct {
	ID          int64  `json:"id"`
	Email       string `json:"email"`
	DisplayName string `json:"display_name"`
	// ProjectID: the client new tickets to this address go to; nil = the mailbox's.
	ProjectID *int64 `json:"project_id"`
	// Routing: group, priority, agent and tags of its new tickets; empty
	// values follow the mailbox (see routing.go).
	Routing Routing `json:"routing"`
}

const maxAliases = 50

// alias finds one of the mailbox's aliases by address.
func (m *Mailbox) alias(email string) *Alias {
	email = strings.TrimSpace(email)
	if email == "" {
		return nil
	}
	for i := range m.Aliases {
		if strings.EqualFold(m.Aliases[i].Email, email) {
			return &m.Aliases[i]
		}
	}
	return nil
}

// owns: the address is the mailbox's own or one of its aliases.
func (m *Mailbox) owns(email string) bool {
	return strings.EqualFold(email, m.Email) || m.alias(email) != nil
}

// fromAddress is who a ticket's mail is from: its alias (with the mailbox's
// name when the alias has none), or the mailbox itself. An alias removed
// since falls back to the mailbox.
func (m *Mailbox) fromAddress(replyFrom string) Address {
	if a := m.alias(replyFrom); a != nil {
		name := a.DisplayName
		if name == "" {
			name = m.DisplayName
		}
		return Address{Name: name, Email: a.Email}
	}
	return Address{Name: m.DisplayName, Email: m.Email}
}

// aliasFor picks the alias a message was sent to: To first, then Cc, then
// the delivery headers (a Bcc or a forwarding rule).
func (m *Mailbox) aliasFor(p *Parsed) *Alias {
	if len(m.Aliases) == 0 {
		return nil
	}
	for _, list := range [][]Address{p.To, p.Cc} {
		for _, a := range list {
			if al := m.alias(a.Email); al != nil {
				return al
			}
		}
	}
	for _, e := range p.DeliveredTo {
		if al := m.alias(e); al != nil {
			return al
		}
	}
	return nil
}

func loadAliases(ctx context.Context, q rowQuerier, ids []int64) (map[int64][]Alias, error) {
	rows, err := q.Query(ctx, `SELECT mailbox_id, id, email, display_name, project_id, routing FROM mailbox_aliases
		WHERE mailbox_id = ANY($1) ORDER BY lower(email)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]Alias{}
	for rows.Next() {
		var mid int64
		var a Alias
		if err := rows.Scan(&mid, &a.ID, &a.Email, &a.DisplayName, &a.ProjectID, &a.Routing); err != nil {
			return nil, err
		}
		a.Routing.TagIDs = append([]int64{}, a.Routing.TagIDs...)
		out[mid] = append(out[mid], a)
	}
	return out, rows.Err()
}

// withAliases fills in the mailboxes' aliases (never nil, so the JSON is a list).
func withAliases(ctx context.Context, q rowQuerier, mbs ...*Mailbox) error {
	ids := make([]int64, len(mbs))
	for i, m := range mbs {
		ids[i] = m.ID
	}
	all, err := loadAliases(ctx, q, ids)
	if err != nil {
		return err
	}
	for _, m := range mbs {
		m.Aliases = all[m.ID]
		if m.Aliases == nil {
			m.Aliases = []Alias{}
		}
	}
	return nil
}

// normaliseAliases checks a mailbox's new alias list.
func normaliseAliases(mailboxEmail string, in []Alias) ([]Alias, error) {
	if len(in) > maxAliases {
		return nil, fmt.Errorf("a mailbox can have %d aliases at most", maxAliases)
	}
	seen := map[string]bool{}
	out := make([]Alias, 0, len(in))
	for _, a := range in {
		e := strings.ToLower(strings.TrimSpace(a.Email))
		if e == "" {
			continue
		}
		if p, err := netmail.ParseAddress(e); err != nil || p.Address != e || !strings.Contains(e[strings.LastIndex(e, "@")+1:], ".") {
			return nil, fmt.Errorf("%q is not an email address", a.Email)
		}
		if e == strings.ToLower(mailboxEmail) {
			return nil, fmt.Errorf("%s is the mailbox's own address, not an alias", e)
		}
		if seen[e] {
			return nil, fmt.Errorf("%s is listed twice", e)
		}
		seen[e] = true
		name := strings.TrimSpace(a.DisplayName)
		if len([]rune(name)) > 100 {
			return nil, fmt.Errorf("the name for %s is too long (100 characters at most)", e)
		}
		pid := a.ProjectID
		if pid != nil && *pid <= 0 {
			pid = nil
		}
		out = append(out, Alias{Email: e, DisplayName: name, ProjectID: pid, Routing: a.Routing})
	}
	return out, nil
}

var errAliasTaken = errors.New("alias taken")

// saveAliases replaces a mailbox's aliases with the (normalised) list;
// project is the mailbox's client.
func saveAliases(ctx context.Context, tx pgx.Tx, mailboxID int64, project *int64, list []Alias) error {
	emails := make([]string, len(list))
	for i, a := range list {
		emails[i] = a.Email
	}
	if _, err := tx.Exec(ctx, `DELETE FROM mailbox_aliases WHERE mailbox_id=$1 AND NOT (lower(email) = ANY($2))`, mailboxID, emails); err != nil {
		return err
	}
	for _, a := range list {
		var other string
		if err := tx.QueryRow(ctx, `SELECT email FROM mailboxes WHERE lower(email)=$1 AND id <> $2`, a.Email, mailboxID).Scan(&other); err == nil {
			return badRequest(fmt.Sprintf("%s is already set up as a mailbox of its own.", a.Email))
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if a.ProjectID != nil {
			if err := tx.QueryRow(ctx, `SELECT id FROM ticket_projects WHERE id=$1`, *a.ProjectID).Scan(new(int64)); err != nil {
				return badRequest(fmt.Sprintf("The client for %s does not exist.", a.Email))
			}
		}
		client := project
		if a.ProjectID != nil {
			client = a.ProjectID
		}
		if err := a.Routing.check(ctx, tx, a.Email, client); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `INSERT INTO mailbox_aliases (mailbox_id, email, display_name, project_id, routing) VALUES ($1,$2,$3,$4,$5)
			ON CONFLICT (lower(email)) DO UPDATE SET display_name=EXCLUDED.display_name, project_id=EXCLUDED.project_id, routing=EXCLUDED.routing
			WHERE mailbox_aliases.mailbox_id = EXCLUDED.mailbox_id`, mailboxID, a.Email, a.DisplayName, a.ProjectID, a.Routing)
		if err != nil {
			var pg *pgconn.PgError
			if errors.As(err, &pg) && pg.Code == "23505" {
				return httpx.NewError(http.StatusConflict, "conflict", fmt.Sprintf("%s is already an alias of another mailbox.", a.Email))
			}
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.NewError(http.StatusConflict, "conflict", fmt.Sprintf("%s is already an alias of another mailbox.", a.Email))
		}
	}
	return nil
}
