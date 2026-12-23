-- +goose Up

-- Personal API tokens (Settings → API tokens). A token acts as its owner,
-- with their role, clients and modules; only its hash is kept.
CREATE TABLE api_tokens (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         text NOT NULL,
    prefix       text NOT NULL,          -- the first characters, to recognise it
    token_hash   bytea NOT NULL UNIQUE,  -- sha256 of the token
    can_write    boolean NOT NULL DEFAULT false,
    expires_at   timestamptz,            -- NULL: never
    last_used_at timestamptz,
    last_used_ip inet,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_tokens_user_idx ON api_tokens (user_id);

-- +goose Down
DROP TABLE api_tokens;
