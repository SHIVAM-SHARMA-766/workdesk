-- +goose Up

-- Merge: a merged ticket is closed and points at the ticket that took its
-- conversation. Its messages move there, so replies to either thread land
-- on the one that stays.
ALTER TABLE tickets
    ADD COLUMN merged_into_id bigint REFERENCES tickets(id) ON DELETE SET NULL,
    ADD COLUMN merged_at      timestamptz,
    -- People copied on every reply (filled in the reply box; e.g. the
    -- requesters of tickets merged into this one).
    ADD COLUMN cc_emails      text[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT tickets_merge_not_self CHECK (merged_into_id IS NULL OR merged_into_id <> id),
    ADD CONSTRAINT tickets_cc_max CHECK (cardinality(cc_emails) <= 20);
CREATE INDEX tickets_merged_into_idx ON tickets (merged_into_id) WHERE merged_into_id IS NOT NULL;
-- The ticket a message came from when it was moved in by a merge.
ALTER TABLE messages ADD COLUMN merged_from_id bigint REFERENCES tickets(id) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE messages DROP COLUMN merged_from_id;
DROP INDEX tickets_merged_into_idx;
ALTER TABLE tickets DROP CONSTRAINT tickets_cc_max, DROP CONSTRAINT tickets_merge_not_self,
    DROP COLUMN cc_emails, DROP COLUMN merged_at, DROP COLUMN merged_into_id;
