-- +goose Up
-- Archive: resolved and closed tickets put away, by hand or automatically
-- some days after they were closed (Settings › Archive). They leave lists,
-- counts and views but stay in reports, search and contact history; a new
-- email on one brings it back.
ALTER TABLE tickets
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN archived_by bigint REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX tickets_archive_idx ON tickets (archived_at) WHERE archived_at IS NOT NULL;

-- +goose Down
DROP INDEX tickets_archive_idx;
ALTER TABLE tickets DROP COLUMN archived_by, DROP COLUMN archived_at;
