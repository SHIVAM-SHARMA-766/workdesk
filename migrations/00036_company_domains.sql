-- +goose Up
-- Email domains per company: a requester from one of them (or a subdomain)
-- belongs to that company. Each domain belongs to one company.
CREATE TABLE company_domains (
    domain     text PRIMARY KEY CHECK (domain = lower(domain) AND domain <> ''),
    company_id bigint NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX company_domains_company_idx ON company_domains (company_id);

-- The old single domain moves over (free-mail providers and duplicates are
-- dropped; the oldest company keeps a shared domain).
INSERT INTO company_domains (domain, company_id)
SELECT DISTINCT ON (d) d, id FROM (
    SELECT id, regexp_replace(regexp_replace(lower(trim(domain)), '^(https?://)?(www\.)?', ''), '[/?#].*$', '') AS d FROM companies
) x
WHERE d ~ '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,63}$'
  AND d NOT IN ('gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.in', 'yahoo.co.in', 'yahoo.co.uk', 'outlook.com', 'outlook.in',
                'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com',
                'pm.me', 'rediffmail.com', 'aol.com', 'zoho.com', 'zohomail.in', 'yandex.com', 'gmx.com', 'gmx.net', 'mail.com', 'tutanota.com')
ORDER BY d, id;

-- companies.domain stays as the readable list (search and cards use it).
-- +goose StatementBegin
CREATE FUNCTION company_domains_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cid bigint;
BEGIN
    FOR cid IN SELECT DISTINCT x FROM unnest(ARRAY[
        CASE WHEN TG_OP <> 'INSERT' THEN OLD.company_id END,
        CASE WHEN TG_OP <> 'DELETE' THEN NEW.company_id END]) x WHERE x IS NOT NULL
    LOOP
        UPDATE companies SET domain = coalesce((SELECT string_agg(domain, ', ' ORDER BY domain) FROM company_domains WHERE company_id = cid), '')
        WHERE id = cid;
    END LOOP;
    RETURN NULL;
END $$;
-- +goose StatementEnd
CREATE TRIGGER company_domains_sync AFTER INSERT OR UPDATE OR DELETE ON company_domains
    FOR EACH ROW EXECUTE FUNCTION company_domains_sync();

UPDATE companies c SET domain = coalesce((SELECT string_agg(domain, ', ' ORDER BY domain) FROM company_domains d WHERE d.company_id = c.id), '');

-- The company an email address belongs to: the saved contact's company
-- first, else the longest matching domain (acme.com covers eu.acme.com).
-- +goose StatementBegin
CREATE FUNCTION company_for_email(addr text) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        (SELECT ct.company_id FROM contact_emails ce JOIN contacts ct ON ct.id = ce.contact_id
          WHERE ce.email = lower(trim(addr)) AND ct.company_id IS NOT NULL LIMIT 1),
        (SELECT cd.company_id FROM company_domains cd
          WHERE split_part(lower(trim(addr)), '@', 2) = cd.domain OR split_part(lower(trim(addr)), '@', 2) LIKE '%.' || cd.domain
          ORDER BY length(cd.domain) DESC LIMIT 1))
$$;
-- +goose StatementEnd

-- +goose Down
DROP FUNCTION company_for_email(text);
DROP TRIGGER company_domains_sync ON company_domains;
DROP FUNCTION company_domains_sync();
DROP TABLE company_domains;
