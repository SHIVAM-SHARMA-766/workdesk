// Package crm tracks people: companies, contacts with a timeline (notes plus
// live helpdesk email), and a calendar/ICS feed of task due dates.
package crm

import (
	"context"
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/boards"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
)

// What this module may read from others.
type MailSource interface {
	MailHistory(ctx context.Context, emails []string, q helpdesk.MailQuery) ([]helpdesk.MailItem, error)
	MailStats(ctx context.Context, emails []string) (helpdesk.MailStats, error)
	TicketBrief(ctx context.Context, id int64) (*helpdesk.TicketBrief, error)
}

type DueSource interface {
	DueBetween(ctx context.Context, from, to string) ([]boards.DueRef, error)
}

type Service struct {
	DB        *pgxpool.Pool
	Files     *files.Store
	Mail      MailSource
	Due       DueSource
	PublicURL string
	Now       func() time.Time
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

var (
	ErrInvalid  = errors.New("invalid")
	ErrConflict = errors.New("conflict")
)

func invalid(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

func clean(s string, max int, field string) (string, error) {
	s = strings.TrimSpace(s)
	if len([]rune(s)) > max {
		return "", invalid("%s is too long (%d characters max)", field, max)
	}
	return s, nil
}

// --- companies ---

type Company struct {
	ID       int64    `json:"id"`
	Name     string   `json:"name"`
	Domain   string   `json:"domain"`  // the domains, comma-separated (for display and search)
	Domains  []string `json:"domains"` // email domains whose people belong here
	Website  string   `json:"website"`
	Location string   `json:"location"`
	Notes    string   `json:"notes"`
	NoteMeta
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	Contacts  int       `json:"contacts"`
	// Tickets from the company's people (by contact email or domain), not
	// counting spam; Open is the ones still in play (new, open, waiting).
	Tickets      int        `json:"tickets"`
	OpenTickets  int        `json:"open_tickets"`
	LastActivity *time.Time `json:"last_activity"` // latest ticket mail or logged interaction
	// Linked is how many contacts a save attached through a new domain.
	Linked int `json:"linked,omitempty"`
}

// companyTickets counts tickets per company with the same company_for_email
// match the ticket list's filter uses. Tickets are first grouped by sender,
// so the match runs once per address rather than once per ticket.
const companyTickets = `(SELECT company_for_email(e.email) AS cid, sum(e.n)::int AS n, sum(e.open)::int AS open, max(e.last_at) AS last_at
	FROM (SELECT lower(trim(t.requester_email)) AS email, count(*) AS n,
		count(*) FILTER (WHERE t.status IN ('new','open','pending')) AS open, max(t.last_message_at) AS last_at
		FROM tickets t WHERE t.status <> 'spam' AND t.deleted_at IS NULL GROUP BY 1) e GROUP BY 1)`

// NoteMeta is who last changed a contact's or company's notes, and when.
type NoteMeta struct {
	NotesUpdatedAt *time.Time `json:"notes_updated_at"`
	NotesUpdatedBy string     `json:"notes_updated_by"` // their name ("" once they are removed)
}

// caller is the signed-in person, or nil (background work and tests).
func caller(ctx context.Context) *int64 {
	if s := auth.FromContext(ctx); s != nil && s.UserID != 0 {
		id := s.UserID
		return &id
	}
	return nil
}

// noteStamp moves the notes stamp when an update changes the notes ($N is
// the new notes; the bare "notes" is the old value).
func noteStamp(n, by string) string {
	return `notes_updated_at = CASE WHEN ` + n + `::text IS DISTINCT FROM notes AND ` + n + ` IS NOT NULL THEN now() ELSE notes_updated_at END,
		notes_updated_by = CASE WHEN ` + n + `::text IS DISTINCT FROM notes AND ` + n + ` IS NOT NULL THEN ` + by + `::bigint ELSE notes_updated_by END`
}

const companySelect = `SELECT c.id, c.name, c.domain, c.website, c.location, c.notes, c.notes_updated_at, ` + "coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = c.notes_updated_by), '')" + `, c.created_at, c.updated_at,
	(SELECT count(*) FROM contacts x WHERE x.company_id = c.id),
	coalesce((SELECT array_agg(d.domain ORDER BY d.domain) FROM company_domains d WHERE d.company_id = c.id), '{}'),
	coalesce(tk.n, 0), coalesce(tk.open, 0),
	GREATEST(tk.last_at, (SELECT max(i.at) FROM interactions i WHERE i.company_id = c.id),
		(SELECT max(i.at) FROM interactions i JOIN contacts x ON x.id = i.contact_id WHERE x.company_id = c.id))
	FROM companies c LEFT JOIN ` + companyTickets + ` tk ON tk.cid = c.id`

func scanCompany(row pgx.Row) (Company, error) {
	var c Company
	err := row.Scan(&c.ID, &c.Name, &c.Domain, &c.Website, &c.Location, &c.Notes, &c.NotesUpdatedAt, &c.NotesUpdatedBy, &c.CreatedAt, &c.UpdatedAt, &c.Contacts, &c.Domains,
		&c.Tickets, &c.OpenTickets, &c.LastActivity)
	return c, err
}

func (s *Service) Companies(ctx context.Context, q string) ([]Company, error) {
	rows, err := s.DB.Query(ctx, companySelect+` WHERE $1 = '' OR c.name ILIKE '%' || $1 || '%' OR c.domain ILIKE '%' || $1 || '%'
		ORDER BY lower(c.name) LIMIT 500`, strings.TrimSpace(q))
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Company, error) { return scanCompany(r) })
	if out == nil {
		out = []Company{}
	}
	return out, err
}

func (s *Service) Company(ctx context.Context, id int64) (Company, error) {
	return scanCompany(s.DB.QueryRow(ctx, companySelect+` WHERE c.id=$1`, id))
}

type CompanyInput struct {
	Name     *string   `json:"name"`
	Domain   *string   `json:"domain"` // one domain, or several comma-separated (older form of Domains)
	Domains  *[]string `json:"domains"`
	Website  *string   `json:"website"`
	Location *string   `json:"location"`
	Notes    *string   `json:"notes"`
}

func normDomain(d string) string {
	d = strings.ToLower(strings.TrimSpace(d))
	d = strings.TrimPrefix(strings.TrimPrefix(d, "https://"), "http://")
	d = strings.TrimPrefix(d, "www.")
	if i := strings.IndexAny(d, "/?#"); i >= 0 {
		d = d[:i]
	}
	return d
}

func (s *Service) SaveCompany(ctx context.Context, id int64, in CompanyInput) (Company, error) {
	if in.Domains == nil && in.Domain != nil {
		ds := strings.Split(*in.Domain, ",")
		in.Domains = &ds
	}
	var domains []string
	if in.Domains != nil {
		var err error
		if domains, err = cleanDomains(*in.Domains); err != nil {
			return Company{}, err
		}
	}
	f := map[string]*string{"name": in.Name, "website": in.Website, "location": in.Location, "notes": in.Notes}
	limits := map[string]int{"name": 120, "website": 300, "location": 120, "notes": 20000}
	for k, p := range f {
		if p != nil {
			v, err := clean(*p, limits[k], k)
			if err != nil {
				return Company{}, err
			}
			*p = v
		}
	}
	if id == 0 && (in.Name == nil || *in.Name == "") {
		return Company{}, invalid("company name is required")
	}
	if id != 0 && in.Name != nil && *in.Name == "" {
		return Company{}, invalid("company name cannot be empty")
	}
	linked := 0
	created := id == 0
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if id == 0 {
			if err := tx.QueryRow(ctx, `INSERT INTO companies (name, website, location, notes, notes_updated_at, notes_updated_by)
				VALUES ($1, coalesce($2,''), coalesce($3,''), coalesce($4,''), CASE WHEN coalesce($4,'') <> '' THEN now() END, CASE WHEN coalesce($4,'') <> '' THEN $5::bigint END) RETURNING id`,
				in.Name, in.Website, in.Location, in.Notes, caller(ctx)).Scan(&id); err != nil {
				return err
			}
		} else {
			tag, err := tx.Exec(ctx, `UPDATE companies SET name=coalesce($2,name), website=coalesce($3,website),
				location=coalesce($4,location), `+noteStamp("$5", "$6")+`, notes=coalesce($5,notes), updated_at=now() WHERE id=$1`,
				id, in.Name, in.Website, in.Location, in.Notes, caller(ctx))
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return pgx.ErrNoRows
			}
		}
		if domains != nil {
			n, err := setDomains(ctx, tx, id, domains)
			linked = n
			if err != nil {
				return err
			}
		}
		return recordSave(ctx, tx, "company", id, created, map[string]bool{"name": in.Name != nil, "website": in.Website != nil,
			"location": in.Location != nil, "notes": in.Notes != nil, "domains": domains != nil})
	})
	if err != nil {
		if strings.Contains(err.Error(), "companies_name_key") {
			return Company{}, fmt.Errorf("%w: a company with that name exists", ErrConflict)
		}
		return Company{}, err
	}
	c, err := s.Company(ctx, id)
	c.Linked = linked
	return c, err
}

// companyFor resolves a company id, or finds/creates one by name.
func (s *Service) companyFor(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, id *int64, name string) (*int64, error) {
	if id != nil && *id != 0 {
		var ok bool
		if err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM companies WHERE id=$1)`, *id).Scan(&ok); err != nil {
			return nil, err
		}
		if !ok {
			return nil, invalid("company not found")
		}
		return id, nil
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, nil
	}
	if len([]rune(name)) > 120 {
		return nil, invalid("company name too long")
	}
	var cid int64
	err := q.QueryRow(ctx, `WITH ins AS (INSERT INTO companies (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id)
		SELECT id FROM ins UNION ALL SELECT id FROM companies WHERE lower(name)=lower($1) LIMIT 1`, name).Scan(&cid)
	return &cid, err
}

func (s *Service) DeleteCompany(ctx context.Context, id int64) error {
	if _, err := s.Company(ctx, id); err != nil {
		return err
	}
	// Job applications from the removed recruiting pipeline still sit in the
	// database (they are kept for data export) and would cascade with the
	// company, so a company that holds any is not deleted.
	var apps int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM applications WHERE company_id=$1`, id).Scan(&apps); err != nil {
		return err
	}
	if apps > 0 {
		return fmt.Errorf("%w: this company holds %d archived job application record(s), kept for data export", ErrConflict, apps)
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var name string
		if err := tx.QueryRow(ctx, `DELETE FROM companies WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "company", id, "deleted", map[string]any{"name": name})
	})
}

// recordSave writes a contact or company save to the audit log: its name
// and which fields the request changed.
func recordSave(ctx context.Context, tx pgx.Tx, entity string, id int64, created bool, sent map[string]bool) error {
	var name string
	if err := tx.QueryRow(ctx, `SELECT name FROM `+map[string]string{"company": "companies", "contact": "contacts"}[entity]+` WHERE id=$1`, id).Scan(&name); err != nil {
		return err
	}
	if created {
		return activity.Record(ctx, tx, entity, id, "created", map[string]any{"name": name})
	}
	fields := []string{}
	for _, k := range []string{"name", "title", "company", "emails", "phone", "linkedin", "source", "website", "location", "domains", "notes"} {
		if sent[k] {
			fields = append(fields, k)
		}
	}
	return activity.Record(ctx, tx, entity, id, "updated", map[string]any{"name": name, "fields": strings.Join(fields, ", ")})
}

// --- contacts ---

type Contact struct {
	ID          int64    `json:"id"`
	CompanyID   *int64   `json:"company_id"`
	CompanyName string   `json:"company_name"`
	Name        string   `json:"name"`
	Emails      []string `json:"emails"`
	Title       string   `json:"title"`
	Phone       string   `json:"phone"`
	LinkedIn    string   `json:"linkedin"`
	Source      string   `json:"source"`
	Notes       string   `json:"notes"`
	NoteMeta
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	LastContact *time.Time `json:"last_contact"` // latest interaction or ticket mail
	Tickets     int        `json:"tickets"`      // tickets they raised
}

const contactSelect = `SELECT x.id, x.company_id, coalesce(c.name, ''), x.name,
	coalesce((SELECT array_agg(e.email ORDER BY e.email) FROM contact_emails e WHERE e.contact_id = x.id), '{}'),
	x.title, x.phone, x.linkedin, x.source, x.notes, x.notes_updated_at, ` + "coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = x.notes_updated_by), '')" + `, x.created_at, x.updated_at,
	GREATEST((SELECT max(i.at) FROM interactions i WHERE i.contact_id = x.id), tk.last_at), coalesce(tk.n, 0)::int
	FROM contacts x LEFT JOIN LATERAL (SELECT max(t.last_message_at) AS last_at, count(*) AS n FROM tickets t
		WHERE lower(t.requester_email) IN (SELECT e.email FROM contact_emails e WHERE e.contact_id = x.id) AND t.status <> 'spam' AND t.deleted_at IS NULL) tk ON true LEFT JOIN companies c ON c.id = x.company_id`

func scanContact(row pgx.Row) (Contact, error) {
	var c Contact
	err := row.Scan(&c.ID, &c.CompanyID, &c.CompanyName, &c.Name, &c.Emails, &c.Title, &c.Phone, &c.LinkedIn, &c.Source, &c.Notes, &c.NotesUpdatedAt, &c.NotesUpdatedBy,
		&c.CreatedAt, &c.UpdatedAt, &c.LastContact, &c.Tickets)
	return c, err
}

// digitsOnly keeps the digits of a search, so "+91 98-765" finds a phone
// number however it was written.
func digitsOnly(q string) string {
	var b strings.Builder
	for _, r := range q {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func (s *Service) Contacts(ctx context.Context, q string, companyID int64) ([]Contact, error) {
	q = strings.TrimSpace(q)
	rows, err := s.DB.Query(ctx, contactSelect+` WHERE ($1 = '' OR x.name ILIKE '%' || $1 || '%' OR x.title ILIKE '%' || $1 || '%'
		OR c.name ILIKE '%' || $1 || '%' OR EXISTS (SELECT 1 FROM contact_emails e WHERE e.contact_id = x.id AND e.email ILIKE '%' || $1 || '%')
		OR (length($3) >= 3 AND regexp_replace(x.phone, '\D', '', 'g') LIKE '%' || $3 || '%'))
		AND ($2 = 0 OR x.company_id = $2) ORDER BY lower(x.name) LIMIT 1000`, q, companyID, digitsOnly(q))
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Contact, error) { return scanContact(r) })
	if out == nil {
		out = []Contact{}
	}
	return out, err
}

func (s *Service) Contact(ctx context.Context, id int64) (Contact, error) {
	return scanContact(s.DB.QueryRow(ctx, contactSelect+` WHERE x.id=$1`, id))
}

func (s *Service) ContactByEmail(ctx context.Context, email string) (Contact, error) {
	return scanContact(s.DB.QueryRow(ctx, contactSelect+` WHERE x.id = (SELECT contact_id FROM contact_emails WHERE email=lower($1))`, strings.TrimSpace(email)))
}

type ContactInput struct {
	Name        *string   `json:"name"`
	Emails      *[]string `json:"emails"`
	CompanyID   *int64    `json:"company_id"` // 0 clears
	CompanyName *string   `json:"company_name"`
	Title       *string   `json:"title"`
	Phone       *string   `json:"phone"`
	LinkedIn    *string   `json:"linkedin"`
	Source      *string   `json:"source"`
	Notes       *string   `json:"notes"`
}

func normEmails(in []string) ([]string, error) {
	seen := map[string]bool{}
	var out []string
	for _, e := range in {
		e = strings.ToLower(strings.TrimSpace(e))
		if e == "" || seen[e] {
			continue
		}
		a, err := mail.ParseAddress(e)
		if err != nil || a.Address != e || !strings.Contains(e[strings.Index(e, "@"):], ".") {
			return nil, invalid("invalid email %q", e)
		}
		seen[e] = true
		out = append(out, e)
	}
	if len(out) > 10 {
		return nil, invalid("at most 10 emails per contact")
	}
	return out, nil
}

func (s *Service) SaveContact(ctx context.Context, id int64, in ContactInput) (Contact, error) {
	limits := map[string]int{"name": 120, "title": 120, "phone": 40, "linkedin": 300, "source": 120, "notes": 20000}
	for k, p := range map[string]*string{"name": in.Name, "title": in.Title, "phone": in.Phone, "linkedin": in.LinkedIn, "source": in.Source, "notes": in.Notes} {
		if p != nil {
			v, err := clean(*p, limits[k], k)
			if err != nil {
				return Contact{}, err
			}
			*p = v
		}
	}
	if (id == 0 && (in.Name == nil || *in.Name == "")) || (in.Name != nil && *in.Name == "") {
		return Contact{}, invalid("name is required")
	}
	var emails []string
	if in.Emails != nil {
		var err error
		if emails, err = normEmails(*in.Emails); err != nil {
			return Contact{}, err
		}
	}
	created := id == 0
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		cname := ""
		if in.CompanyName != nil {
			cname = *in.CompanyName
		}
		var company *int64
		clearCompany := in.CompanyID != nil && *in.CompanyID == 0 && cname == ""
		if !clearCompany {
			var err error
			if company, err = s.companyFor(ctx, tx, in.CompanyID, cname); err != nil {
				return err
			}
		}
		// A new contact with no company joins the one that owns their domain.
		if id == 0 && company == nil && in.CompanyID == nil && cname == "" {
			for _, e := range emails {
				c, err := companyByDomain(ctx, tx, e)
				if err != nil {
					return err
				}
				if c != nil {
					company = c
					break
				}
			}
		}
		if id == 0 {
			if err := tx.QueryRow(ctx, `INSERT INTO contacts (company_id, name, title, phone, linkedin, source, notes, notes_updated_at, notes_updated_by)
				VALUES ($1,$2,coalesce($3,''),coalesce($4,''),coalesce($5,''),coalesce($6,''),coalesce($7,''),
				CASE WHEN coalesce($7,'') <> '' THEN now() END, CASE WHEN coalesce($7,'') <> '' THEN $8::bigint END) RETURNING id`,
				company, in.Name, in.Title, in.Phone, in.LinkedIn, in.Source, in.Notes, caller(ctx)).Scan(&id); err != nil {
				return err
			}
		} else {
			tag, err := tx.Exec(ctx, `UPDATE contacts SET name=coalesce($2,name), title=coalesce($3,title), phone=coalesce($4,phone),
				linkedin=coalesce($5,linkedin), source=coalesce($6,source), `+noteStamp("$7", "$10")+`, notes=coalesce($7,notes),
				company_id = CASE WHEN $8 THEN NULL WHEN $9::bigint IS NOT NULL THEN $9 ELSE company_id END, updated_at=now() WHERE id=$1`,
				id, in.Name, in.Title, in.Phone, in.LinkedIn, in.Source, in.Notes, clearCompany, company, caller(ctx))
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return pgx.ErrNoRows
			}
		}
		if in.Emails != nil {
			if _, err := tx.Exec(ctx, `DELETE FROM contact_emails WHERE contact_id=$1`, id); err != nil {
				return err
			}
			for _, e := range emails {
				var owner int64
				err := tx.QueryRow(ctx, `INSERT INTO contact_emails (email, contact_id) VALUES ($1,$2)
					ON CONFLICT (email) DO UPDATE SET email=EXCLUDED.email RETURNING contact_id`, e, id).Scan(&owner)
				if err != nil {
					return err
				}
				if owner != id {
					var name string
					_ = tx.QueryRow(ctx, `SELECT name FROM contacts WHERE id=$1`, owner).Scan(&name)
					return fmt.Errorf("%w: %s already belongs to %s", ErrConflict, e, name)
				}
			}
		}
		return recordSave(ctx, tx, "contact", id, created, map[string]bool{"name": in.Name != nil, "title": in.Title != nil,
			"company": in.CompanyID != nil || in.CompanyName != nil, "emails": in.Emails != nil, "phone": in.Phone != nil,
			"linkedin": in.LinkedIn != nil, "source": in.Source != nil, "notes": in.Notes != nil})
	})
	if err != nil {
		return Contact{}, err
	}
	return s.Contact(ctx, id)
}

func (s *Service) DeleteContact(ctx context.Context, id int64) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var name string
		if err := tx.QueryRow(ctx, `DELETE FROM contacts WHERE id=$1 RETURNING name`, id).Scan(&name); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM links WHERE (src_type='contact' AND src_id=$1) OR (dst_type='contact' AND dst_id=$1)`, id); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "contact", id, "deleted", map[string]any{"name": name})
	})
}

var freeMail = map[string]bool{"gmail.com": true, "googlemail.com": true, "yahoo.com": true, "yahoo.in": true, "outlook.com": true,
	"hotmail.com": true, "live.com": true, "icloud.com": true, "me.com": true, "proton.me": true, "protonmail.com": true,
	"rediffmail.com": true, "aol.com": true, "zoho.com": true, "yandex.com": true, "gmx.com": true,
	"yahoo.co.in": true, "yahoo.co.uk": true, "outlook.in": true, "hotmail.co.uk": true, "msn.com": true, "mac.com": true, "pm.me": true,
	"zohomail.in": true, "gmx.net": true, "mail.com": true, "tutanota.com": true}

// FromTicket returns the contact for a ticket's requester, creating it (and a
// company from a non-free-mail domain) when needed, and links the two.
func (s *Service) FromTicket(ctx context.Context, ticketID int64) (Contact, bool, error) {
	b, err := s.Mail.TicketBrief(ctx, ticketID)
	if err != nil {
		if errors.Is(err, entity.ErrNotFound) {
			return Contact{}, false, pgx.ErrNoRows
		}
		return Contact{}, false, err
	}
	email := strings.ToLower(strings.TrimSpace(b.RequesterEmail))
	if email == "" {
		return Contact{}, false, invalid("this ticket has no requester address")
	}
	if c, err := s.ContactByEmail(ctx, email); err == nil {
		_ = links.Add(ctx, s.DB, "ticket", ticketID, "contact", c.ID, "requester")
		return c, false, nil
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return Contact{}, false, err
	}
	name := strings.TrimSpace(b.RequesterName)
	if name == "" {
		name = email[:strings.Index(email, "@")]
	}
	in := ContactInput{Name: &name, Emails: &[]string{email}}
	if domain := orgDomain(email[strings.Index(email, "@")+1:]); !freeMail[domain] {
		cid, err := companyByDomain(ctx, s.DB, email)
		switch {
		case err == nil && cid != nil:
			in.CompanyID = cid
		case err == nil:
			label := domain[:strings.Index(domain+".", ".")]
			cname := strings.ToUpper(label[:1]) + label[1:]
			c, err := s.SaveCompany(ctx, 0, CompanyInput{Name: &cname, Domains: &[]string{domain}})
			if err != nil && !errors.Is(err, ErrConflict) {
				return Contact{}, false, err
			}
			if err == nil {
				in.CompanyID = &c.ID
			} else {
				in.CompanyName = &cname // name taken: attach to the existing company
			}
		default:
			return Contact{}, false, err
		}
	}
	c, err := s.SaveContact(ctx, 0, in)
	if err != nil {
		return Contact{}, false, err
	}
	_ = links.Add(ctx, s.DB, "ticket", ticketID, "contact", c.ID, "requester")
	return c, true, nil
}

// requesterTickets picks, per customer address with no contact yet, its
// latest real ticket (not automated mail or spam).
const requesterTickets = `SELECT DISTINCT ON (lower(t.requester_email)) t.id FROM tickets t
	WHERE NOT t.automated AND t.status <> 'spam' AND t.deleted_at IS NULL AND t.requester_email LIKE '%_@_%'
	AND NOT EXISTS (SELECT 1 FROM contact_emails ce WHERE ce.email = lower(t.requester_email))
	AND NOT EXISTS (SELECT 1 FROM mailboxes m WHERE lower(m.email) = lower(t.requester_email))
	ORDER BY lower(t.requester_email), t.created_at DESC, t.id DESC`

// RequestersWithoutContact counts customers who wrote in but are not contacts.
func (s *Service) RequestersWithoutContact(ctx context.Context) (int, error) {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT count(*) FROM (`+requesterTickets+`) x`).Scan(&n)
	return n, err
}

// ContactsFromTickets files every such customer as a contact (with a company
// for non-free-mail domains), up to 1000 at a time. It returns how many it made.
func (s *Service) ContactsFromTickets(ctx context.Context) (int, error) {
	rows, err := s.DB.Query(ctx, requesterTickets+` LIMIT 1000`)
	if err != nil {
		return 0, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return 0, err
	}
	made := 0
	for _, id := range ids {
		if _, created, err := s.FromTicket(ctx, id); errors.Is(err, pgx.ErrNoRows) || errors.Is(err, ErrInvalid) {
			continue // deleted meanwhile, or no usable address
		} else if err != nil {
			return made, err
		} else if created {
			made++
		}
	}
	return made, nil
}

// --- interactions & timeline ---

type Interaction struct {
	ID        int64      `json:"id"`
	ContactID *int64     `json:"contact_id"`
	CompanyID *int64     `json:"company_id"`
	Kind      string     `json:"kind"`
	Body      string     `json:"body"`
	At        time.Time  `json:"at"`
	UpdatedAt *time.Time `json:"updated_at"` // last edit, if any
}

type InteractionInput struct {
	ContactID *int64     `json:"contact_id"`
	CompanyID *int64     `json:"company_id"`
	Kind      string     `json:"kind"`
	Body      string     `json:"body"`
	At        *time.Time `json:"at"`
}

func (s *Service) AddInteraction(ctx context.Context, in InteractionInput) (Interaction, error) {
	switch in.Kind {
	case "note", "call", "meeting", "message":
	default:
		return Interaction{}, invalid("kind must be note, call, meeting or message")
	}
	body, err := clean(in.Body, 20000, "text")
	if err != nil {
		return Interaction{}, err
	}
	if body == "" {
		return Interaction{}, invalid("text is empty")
	}
	if in.ContactID == nil && in.CompanyID == nil {
		return Interaction{}, invalid("attach the entry to a contact or company")
	}
	at := s.now()
	if in.At != nil {
		at = *in.At
	}
	var it Interaction
	err = s.DB.QueryRow(ctx, `INSERT INTO interactions (contact_id, company_id, kind, body, at, created_by) VALUES ($1,$2,$3,$4,$5,$6)
		RETURNING id, contact_id, company_id, kind, body, at, updated_at`, in.ContactID, in.CompanyID, in.Kind, body, at, caller(ctx)).
		Scan(&it.ID, &it.ContactID, &it.CompanyID, &it.Kind, &it.Body, &it.At, &it.UpdatedAt)
	if err != nil && strings.Contains(err.Error(), "foreign key") {
		return it, invalid("contact or company not found")
	}
	return it, err
}

// InteractionEdit changes a logged entry's type or text.
type InteractionEdit struct {
	Kind *string `json:"kind"`
	Body *string `json:"body"`
}

func (s *Service) EditInteraction(ctx context.Context, id int64, in InteractionEdit) (Interaction, error) {
	if in.Kind != nil {
		switch *in.Kind {
		case "note", "call", "meeting", "message":
		default:
			return Interaction{}, invalid("kind must be note, call, meeting or message")
		}
	}
	if in.Body != nil {
		body, err := clean(*in.Body, 20000, "text")
		if err != nil {
			return Interaction{}, err
		}
		if body == "" {
			return Interaction{}, invalid("text is empty: delete the entry instead")
		}
		in.Body = &body
	}
	var it Interaction
	err := s.DB.QueryRow(ctx, `UPDATE interactions SET kind=coalesce($2,kind), body=coalesce($3,body),
		updated_at = CASE WHEN coalesce($2,kind) <> kind OR coalesce($3,body) <> body THEN now() ELSE updated_at END
		WHERE id=$1 RETURNING id, contact_id, company_id, kind, body, at, updated_at`, id, in.Kind, in.Body).
		Scan(&it.ID, &it.ContactID, &it.CompanyID, &it.Kind, &it.Body, &it.At, &it.UpdatedAt)
	return it, err
}

// ContactDetail is a contact; their history comes from ContactHistory.
type ContactDetail struct {
	Contact Contact `json:"contact"`
}

func (s *Service) ContactDetail(ctx context.Context, id int64) (*ContactDetail, error) {
	c, err := s.Contact(ctx, id)
	if err != nil {
		return nil, err
	}
	return &ContactDetail{Contact: c}, nil
}

// CompanyDetail is a company and its people; history comes from
// CompanyHistory.
type CompanyDetail struct {
	Company  Company   `json:"company"`
	Contacts []Contact `json:"contacts"`
}

func (s *Service) CompanyDetail(ctx context.Context, id int64) (*CompanyDetail, error) {
	c, err := s.Company(ctx, id)
	if err != nil {
		return nil, err
	}
	d := &CompanyDetail{Company: c}
	if d.Contacts, err = s.Contacts(ctx, "", id); err != nil {
		return nil, err
	}
	return d, nil
}
