-- +goose Up
-- Trash: a deleted ticket keeps everything but leaves every list, count,
-- report and background job until it is restored or deleted for good
-- (by an admin, or on its own 30 days after it was deleted).
ALTER TABLE tickets
    ADD COLUMN deleted_at timestamptz,
    ADD COLUMN deleted_by bigint REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX tickets_trash_idx ON tickets (deleted_at) WHERE deleted_at IS NOT NULL;

-- +goose Down
DROP INDEX tickets_trash_idx;
ALTER TABLE tickets DROP COLUMN deleted_by, DROP COLUMN deleted_at;
