package crm

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Company email domains: a requester from acme.com (or eu.acme.com) belongs
// to the company that owns acme.com. Each domain belongs to one company;
// free-mail providers belong to nobody.

// MaxDomains caps the domains of one company.
const MaxDomains = 20

var domainRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$`)

// IsFreeMail reports whether a domain is a public email provider.
func IsFreeMail(d string) bool { return freeMail[strings.ToLower(d)] }

// cleanDomains normalises a list of domains ("https://www.acme.com/x",
// "@acme.com" and "sam@acme.com" all mean acme.com), drops repeats and
// refuses bad or free-mail ones.
func cleanDomains(in []string) ([]string, error) {
	seen := map[string]bool{}
	out := []string{}
	for _, raw := range in {
		d := normDomain(raw)
		if i := strings.LastIndex(d, "@"); i >= 0 {
			d = d[i+1:]
		}
		d = strings.TrimSuffix(d, ".")
		if d == "" || seen[d] {
			continue
		}
		if len(d) > 253 || !domainRe.MatchString(d) {
			return nil, invalid("%q is not an email domain (like acme.com)", strings.TrimSpace(raw))
		}
		if freeMail[d] {
			return nil, invalid("%s is a free email provider: people from many companies use it, so it cannot belong to one", d)
		}
		seen[d] = true
		out = append(out, d)
	}
	if len(out) > MaxDomains {
		return nil, invalid("a company can have up to %d domains", MaxDomains)
	}
	return out, nil
}

// setDomains makes a company's domains exactly these, refusing a domain
// another company owns, and links contacts without a company whose address
// is in a new domain. It returns how many contacts it linked.
func setDomains(ctx context.Context, tx pgx.Tx, companyID int64, domains []string) (int, error) {
	var owner string
	err := tx.QueryRow(ctx, `SELECT d.domain || ' already belongs to ' || c.name FROM company_domains d JOIN companies c ON c.id = d.company_id
		WHERE d.domain = ANY($1) AND d.company_id <> $2 ORDER BY d.domain LIMIT 1`, domains, companyID).Scan(&owner)
	if err == nil {
		return 0, fmt.Errorf("%w: %s", ErrConflict, owner)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM company_domains WHERE company_id = $1 AND NOT (domain = ANY($2))`, companyID, domains); err != nil {
		return 0, err
	}
	rows, err := tx.Query(ctx, `INSERT INTO company_domains (domain, company_id) SELECT unnest($1::text[]), $2
		ON CONFLICT (domain) DO NOTHING RETURNING domain`, domains, companyID)
	if err != nil {
		return 0, err
	}
	var added []string
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			rows.Close()
			return 0, err
		}
		added = append(added, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	if len(added) == 0 {
		return 0, nil
	}
	tag, err := tx.Exec(ctx, `UPDATE contacts SET company_id = $1, updated_at = now()
		WHERE company_id IS NULL AND id IN (SELECT ce.contact_id FROM contact_emails ce, unnest($2::text[]) d
		  WHERE split_part(ce.email, '@', 2) = d OR split_part(ce.email, '@', 2) LIKE '%.' || d)`, companyID, added)
	if err != nil {
		return 0, err
	}
	return int(tag.RowsAffected()), nil
}

// companyByDomain finds the company that owns an address's domain (the
// longest match), or nil.
func companyByDomain(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, email string) (*int64, error) {
	at := strings.LastIndex(email, "@")
	if at < 0 {
		return nil, nil
	}
	d := strings.ToLower(strings.TrimSpace(email[at+1:]))
	var id int64
	err := q.QueryRow(ctx, `SELECT company_id FROM company_domains WHERE $1 = domain OR $1 LIKE '%.' || domain
		ORDER BY length(domain) DESC LIMIT 1`, d).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &id, nil
}

// secondLevel are labels that sit under a country code (example.co.uk).
var secondLevel = map[string]bool{"co": true, "com": true, "org": true, "net": true, "ac": true, "gov": true, "edu": true, "ltd": true, "plc": true, "gen": true, "firm": true, "nic": true, "res": true}

// orgDomain is the organisation's own domain behind a mail host:
// email.openai.com → openai.com, mail.acme.co.uk → acme.co.uk.
func orgDomain(d string) string {
	d = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(d), "."))
	parts := strings.Split(d, ".")
	n := 2
	if len(parts) >= 3 && len(parts[len(parts)-1]) == 2 && secondLevel[parts[len(parts)-2]] {
		n = 3
	}
	if len(parts) <= n {
		return d
	}
	return strings.Join(parts[len(parts)-n:], ".")
}
