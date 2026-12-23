-- +goose Up

-- Outgoing webhooks (Settings → Webhooks): a signed JSON POST to a URL when
-- a ticket, contact or company changes.
CREATE TABLE webhooks (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name          text NOT NULL,
    url           text NOT NULL,
    secret_enc    bytea NOT NULL,          -- signing secret, sealed with the master key
    headers_enc   bytea,                   -- custom request headers (JSON), sealed
    events        text[] NOT NULL,
    active        boolean NOT NULL DEFAULT true,
    failing_since timestamptz,             -- first delivery that gave up since the last success
    disabled_at   timestamptz,             -- turned off automatically after failing for days
    created_by    bigint REFERENCES users(id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per event per webhook. Written in the same transaction as the
-- change, so a change that rolls back sends nothing; a worker posts them.
CREATE TABLE webhook_deliveries (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    webhook_id    bigint NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event         text NOT NULL,
    payload       jsonb NOT NULL,
    status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ok', 'failed')),
    attempts      int NOT NULL DEFAULT 0,
    next_at       timestamptz NOT NULL DEFAULT now(),
    response_code int,
    response_body text NOT NULL DEFAULT '',
    error         text NOT NULL DEFAULT '',
    duration_ms   int,
    created_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz
);
CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_hook_idx ON webhook_deliveries (webhook_id, id DESC);

-- +goose Down
DROP TABLE webhook_deliveries;
DROP TABLE webhooks;
