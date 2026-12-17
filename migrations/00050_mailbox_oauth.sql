-- +goose Up
-- Mailboxes can sign in with a Google or Microsoft account (OAuth) instead
-- of an app password. Each workspace uses its own OAuth app (client id and
-- secret made in its Google Cloud / Microsoft Entra console). For an OAuth
-- mailbox, password_enc holds the refresh token.
ALTER TABLE mailboxes ADD COLUMN auth_method text NOT NULL DEFAULT 'password'
    CHECK (auth_method IN ('password', 'google', 'microsoft'));

CREATE TABLE oauth_apps (
    provider   text PRIMARY KEY CHECK (provider IN ('google', 'microsoft')),
    client_id  text NOT NULL,
    secret_enc bytea NOT NULL,
    -- Microsoft directory (tenant) id or domain; '' = any account ("common").
    tenant     text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- A sign-in in progress: single use, valid for a few minutes.
CREATE TABLE oauth_states (
    state      text PRIMARY KEY,
    provider   text NOT NULL,
    mailbox_id bigint REFERENCES mailboxes(id) ON DELETE CASCADE,
    user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    verifier   text NOT NULL,
    options    jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE oauth_states;
DROP TABLE oauth_apps;
ALTER TABLE mailboxes DROP COLUMN auth_method;
