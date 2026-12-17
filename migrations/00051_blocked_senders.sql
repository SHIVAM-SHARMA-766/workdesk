-- +goose Up
-- Blocked senders: an address (ravi@spam.io) or a domain (spam.io, which
-- also covers its subdomains). New mail from them becomes a ticket already
-- marked as spam: no rules, acknowledgement, SLA or notifications.
CREATE TABLE blocked_senders (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    pattern     text NOT NULL,
    note        text NOT NULL DEFAULT '',
    created_by  bigint REFERENCES users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    hits        int NOT NULL DEFAULT 0,
    last_hit_at timestamptz
);
CREATE UNIQUE INDEX blocked_senders_pattern_idx ON blocked_senders (lower(pattern));

-- +goose Down
DROP TABLE blocked_senders;
