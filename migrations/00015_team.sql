-- +goose Up

-- Team: several people (agents) share one workdesk. The first user stays the
-- owner; everyone else is invited by email and gets a role plus the modules
-- they may open.
ALTER TABLE users
    ADD COLUMN name          text NOT NULL DEFAULT '',
    ADD COLUMN role          text NOT NULL DEFAULT 'agent' CHECK (role IN ('owner', 'admin', 'agent', 'viewer')),
    ADD COLUMN modules       text[] NOT NULL DEFAULT '{tickets,boards,kb}',
    ADD COLUMN status        text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'deactivated')),
    ADD COLUMN invited_by    bigint REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN last_login_at timestamptz;

UPDATE users SET role = 'owner', modules = '{tickets,boards,kb,canvas,contacts,journal}'
WHERE id = (SELECT min(id) FROM users);

-- Exactly one owner.
CREATE UNIQUE INDEX users_single_owner ON users (role) WHERE role = 'owner';

-- One-time links sent by email: invitations and password resets. Only the
-- SHA-256 of the token is stored.
CREATE TABLE user_tokens (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose     text NOT NULL CHECK (purpose IN ('invite', 'reset')),
    token_hash  bytea NOT NULL UNIQUE,
    expires_at  timestamptz NOT NULL,
    used_at     timestamptz,
    created_by  bigint REFERENCES users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_tokens_user_idx ON user_tokens (user_id, purpose);

-- +goose Down
DROP TABLE user_tokens;
DROP INDEX users_single_owner;
ALTER TABLE users DROP COLUMN last_login_at, DROP COLUMN invited_by, DROP COLUMN status,
    DROP COLUMN modules, DROP COLUMN role, DROP COLUMN name;
