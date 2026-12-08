-- +goose Up

-- Gmail's Sent folder is synced separately so replies written in Gmail itself
-- show up on their tickets.
ALTER TABLE mailboxes
    ADD COLUMN sent_folder      text NOT NULL DEFAULT '',  -- discovered via \Sent special-use
    ADD COLUMN sent_uidvalidity bigint NOT NULL DEFAULT 0,
    ADD COLUMN sent_last_uid    bigint NOT NULL DEFAULT 0;

-- "Remind me if they have not replied by ..."
ALTER TABLE tickets ADD COLUMN follow_up_at timestamptz;
CREATE INDEX tickets_follow_up_idx ON tickets (follow_up_at) WHERE follow_up_at IS NOT NULL;

CREATE TABLE reply_templates (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text NOT NULL,
    body        text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT reply_templates_name_len CHECK (char_length(name) BETWEEN 1 AND 100)
);
CREATE UNIQUE INDEX reply_templates_name_key ON reply_templates (lower(name));

-- +goose Down
DROP TABLE reply_templates;
DROP INDEX tickets_follow_up_idx;
ALTER TABLE tickets DROP COLUMN follow_up_at;
ALTER TABLE mailboxes DROP COLUMN sent_folder, DROP COLUMN sent_uidvalidity, DROP COLUMN sent_last_uid;
