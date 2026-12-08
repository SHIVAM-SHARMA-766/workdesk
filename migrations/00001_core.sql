-- +goose Up

-- Single owner account, but modelled as a table so sessions/audit can reference it.
CREATE TABLE users (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email            text NOT NULL,
    password_hash    text NOT NULL,
    totp_secret_enc  bytea,                 -- AES-GCM sealed; NULL until setup starts
    totp_enabled     boolean NOT NULL DEFAULT false,
    totp_last_step   bigint NOT NULL DEFAULT 0, -- replay guard
    failed_logins    int NOT NULL DEFAULT 0,
    locked_until     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE sessions (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash    bytea NOT NULL UNIQUE,    -- sha256 of the cookie value
    user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mfa_passed    boolean NOT NULL DEFAULT false,
    ip            inet,
    user_agent    text NOT NULL DEFAULT '',
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),
    expires_at    timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE recovery_codes (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash  bytea NOT NULL,
    used_at    timestamptz
);
CREATE INDEX recovery_codes_user_idx ON recovery_codes (user_id);

-- Global tags usable on any entity.
CREATE TABLE tags (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text NOT NULL,
    color       text NOT NULL DEFAULT '#64748b',
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT tags_color_hex CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
    CONSTRAINT tags_name_len CHECK (char_length(name) BETWEEN 1 AND 64)
);
CREATE UNIQUE INDEX tags_name_key ON tags (lower(name));

CREATE TABLE entity_tags (
    tag_id       bigint NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    entity_type  text NOT NULL,
    entity_id    bigint NOT NULL,
    PRIMARY KEY (tag_id, entity_type, entity_id)
);
CREATE INDEX entity_tags_entity_idx ON entity_tags (entity_type, entity_id);

-- Generic cross-module links: ticket<->issue<->page<->board<->contact.
CREATE TABLE links (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    src_type    text NOT NULL,
    src_id      bigint NOT NULL,
    dst_type    text NOT NULL,
    dst_id      bigint NOT NULL,
    kind        text NOT NULL DEFAULT 'related',
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (src_type, src_id, dst_type, dst_id, kind)
);
CREATE INDEX links_dst_idx ON links (dst_type, dst_id);

-- Append-only activity stream; feeds timelines, audit and the weekly review.
CREATE TABLE activity (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity_type  text NOT NULL,
    entity_id    bigint NOT NULL,
    action       text NOT NULL,
    data         jsonb NOT NULL DEFAULT '{}',
    ip           inet,
    at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_entity_idx ON activity (entity_type, entity_id, at DESC);
CREATE INDEX activity_at_idx ON activity (at DESC);

-- +goose Down
DROP TABLE activity;
DROP TABLE links;
DROP TABLE entity_tags;
DROP TABLE tags;
DROP TABLE recovery_codes;
DROP TABLE sessions;
DROP TABLE users;
