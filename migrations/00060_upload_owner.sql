-- +goose Up

-- Who uploaded a file waiting to be attached: only they can attach it.
-- Rows from before stay NULL and expire within a day.
ALTER TABLE uploads ADD COLUMN uploaded_by bigint REFERENCES users(id) ON DELETE CASCADE;

-- +goose Down
ALTER TABLE uploads DROP COLUMN uploaded_by;
