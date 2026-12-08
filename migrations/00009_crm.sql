-- +goose Up

CREATE TABLE companies (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text NOT NULL,
    domain      text NOT NULL DEFAULT '',     -- e.g. acme.io; used to suggest companies for new contacts
    website     text NOT NULL DEFAULT '',
    location    text NOT NULL DEFAULT '',
    notes       text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    search      tsvector GENERATED ALWAYS AS (
                  setweight(to_tsvector('simple', coalesce(name, '')), 'A') ||
                  setweight(to_tsvector('simple', coalesce(domain, '') || ' ' || coalesce(notes, '')), 'C')) STORED,
    CONSTRAINT companies_name_len CHECK (char_length(name) BETWEEN 1 AND 120)
);
CREATE UNIQUE INDEX companies_name_key ON companies (lower(name));
CREATE INDEX companies_domain_idx ON companies (lower(domain)) WHERE domain <> '';
CREATE INDEX companies_search_idx ON companies USING gin (search);

CREATE TABLE contacts (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id  bigint REFERENCES companies(id) ON DELETE SET NULL,
    name        text NOT NULL,
    title       text NOT NULL DEFAULT '',     -- job title
    phone       text NOT NULL DEFAULT '',
    linkedin    text NOT NULL DEFAULT '',
    source      text NOT NULL DEFAULT '',     -- how we met: referral, LinkedIn, event...
    notes       text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    search      tsvector GENERATED ALWAYS AS (
                  setweight(to_tsvector('simple', coalesce(name, '')), 'A') ||
                  setweight(to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(notes, '')), 'C')) STORED,
    CONSTRAINT contacts_name_len CHECK (char_length(name) BETWEEN 1 AND 120)
);
CREATE INDEX contacts_company_idx ON contacts (company_id);
CREATE INDEX contacts_search_idx ON contacts USING gin (search);

-- A contact can have several addresses; each address belongs to one contact.
CREATE TABLE contact_emails (
    email       text PRIMARY KEY,             -- stored lower-case
    contact_id  bigint NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    CONSTRAINT contact_emails_lower CHECK (email = lower(email) AND position('@' in email) > 1)
);
CREATE INDEX contact_emails_contact_idx ON contact_emails (contact_id);

-- Manual timeline entries (emails come live from the helpdesk).
CREATE TABLE interactions (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    contact_id      bigint REFERENCES contacts(id) ON DELETE CASCADE,
    company_id      bigint REFERENCES companies(id) ON DELETE CASCADE,
    application_id  bigint,                     -- FK added below
    kind            text NOT NULL CHECK (kind IN ('note','call','meeting','message')),
    body            text NOT NULL,
    at              timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT interactions_target CHECK (contact_id IS NOT NULL OR company_id IS NOT NULL OR application_id IS NOT NULL)
);
CREATE INDEX interactions_contact_idx ON interactions (contact_id, at DESC);
CREATE INDEX interactions_company_idx ON interactions (company_id, at DESC);

CREATE TABLE applications (
    id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id            bigint NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    role                  text NOT NULL,
    status                text NOT NULL DEFAULT 'wishlist'
                          CHECK (status IN ('wishlist','applied','screening','interviewing','offer','accepted','rejected','withdrawn')),
    position              double precision NOT NULL DEFAULT 0,  -- order within the pipeline column
    source                text NOT NULL DEFAULT '',
    url                   text NOT NULL DEFAULT '',
    jd_text               text NOT NULL DEFAULT '',             -- job description snapshot
    location              text NOT NULL DEFAULT '',
    salary_range          text NOT NULL DEFAULT '',
    recruiter_contact_id  bigint REFERENCES contacts(id) ON DELETE SET NULL,
    resume_sha256         text REFERENCES files(sha256),
    resume_name           text NOT NULL DEFAULT '',
    applied_at            date,
    follow_up_at          timestamptz,
    notes                 text NOT NULL DEFAULT '',
    closed_at             timestamptz,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    search                tsvector GENERATED ALWAYS AS (
                            setweight(to_tsvector('simple', coalesce(role, '')), 'A') ||
                            setweight(to_tsvector('simple', left(coalesce(jd_text, ''), 100000) || ' ' || coalesce(notes, '')), 'C')) STORED,
    CONSTRAINT applications_role_len CHECK (char_length(role) BETWEEN 1 AND 160)
);
CREATE INDEX applications_status_idx ON applications (status, position);
CREATE INDEX applications_company_idx ON applications (company_id);
CREATE INDEX applications_follow_up_idx ON applications (follow_up_at) WHERE follow_up_at IS NOT NULL;
CREATE INDEX applications_search_idx ON applications USING gin (search);
ALTER TABLE interactions ADD CONSTRAINT interactions_application_fk
    FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE CASCADE;
CREATE INDEX interactions_application_idx ON interactions (application_id, at DESC);

CREATE TABLE interview_rounds (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    application_id  bigint NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    name            text NOT NULL,
    kind            text NOT NULL DEFAULT 'technical'
                    CHECK (kind IN ('phone','technical','system_design','coding','hr','managerial','assignment','other')),
    scheduled_at    timestamptz,
    duration_min    int NOT NULL DEFAULT 60 CHECK (duration_min BETWEEN 5 AND 600),
    location        text NOT NULL DEFAULT '',   -- room, or meeting link
    interviewers    text NOT NULL DEFAULT '',
    outcome         text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','passed','failed','cancelled')),
    feedback        text NOT NULL DEFAULT '',
    created_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT interview_rounds_name_len CHECK (char_length(name) BETWEEN 1 AND 120)
);
CREATE INDEX interview_rounds_app_idx ON interview_rounds (application_id, scheduled_at);
CREATE INDEX interview_rounds_when_idx ON interview_rounds (scheduled_at) WHERE scheduled_at IS NOT NULL;

CREATE TABLE questions (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id      bigint REFERENCES companies(id) ON DELETE SET NULL,
    application_id  bigint REFERENCES applications(id) ON DELETE SET NULL,
    round_id        bigint REFERENCES interview_rounds(id) ON DELETE SET NULL,
    topic           text NOT NULL DEFAULT '',   -- e.g. Kubernetes, Terraform, behavioural
    question        text NOT NULL,
    my_answer       text NOT NULL DEFAULT '',
    better_answer   text NOT NULL DEFAULT '',
    confidence      int NOT NULL DEFAULT 0 CHECK (confidence BETWEEN 0 AND 5),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    search          tsvector GENERATED ALWAYS AS (
                      setweight(to_tsvector('simple', coalesce(question, '')), 'A') ||
                      setweight(to_tsvector('simple', coalesce(topic, '')), 'B') ||
                      setweight(to_tsvector('simple', coalesce(my_answer, '') || ' ' || coalesce(better_answer, '')), 'C')) STORED,
    CONSTRAINT questions_len CHECK (char_length(question) BETWEEN 1 AND 2000)
);
CREATE INDEX questions_company_idx ON questions (company_id);
CREATE INDEX questions_topic_idx ON questions (lower(topic));
CREATE INDEX questions_search_idx ON questions USING gin (search);

CREATE TABLE offers (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    application_id  bigint NOT NULL UNIQUE REFERENCES applications(id) ON DELETE CASCADE,
    currency        text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
    base            numeric(14,2) NOT NULL DEFAULT 0 CHECK (base >= 0),       -- yearly fixed
    variable        numeric(14,2) NOT NULL DEFAULT 0 CHECK (variable >= 0),   -- yearly bonus at target
    joining_bonus   numeric(14,2) NOT NULL DEFAULT 0 CHECK (joining_bonus >= 0),
    equity          text NOT NULL DEFAULT '',
    work_mode       text NOT NULL DEFAULT 'onsite' CHECK (work_mode IN ('onsite','hybrid','remote')),
    location        text NOT NULL DEFAULT '',
    notice_period   text NOT NULL DEFAULT '',
    joining_date    date,
    deadline        date,
    notes           text NOT NULL DEFAULT '',
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Private ICS subscription URLs (token hash only).
CREATE TABLE calendar_feeds (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash  bytea NOT NULL UNIQUE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    revoked_at  timestamptz,
    last_used_at timestamptz
);

-- +goose Down
DROP TABLE calendar_feeds;
DROP TABLE offers;
DROP TABLE questions;
DROP TABLE interview_rounds;
ALTER TABLE interactions DROP CONSTRAINT interactions_application_fk;
DROP TABLE applications;
DROP TABLE interactions;
DROP TABLE contact_emails;
DROP TABLE contacts;
DROP TABLE companies;
