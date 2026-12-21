-- +goose Up
-- Customer notes: who last changed a contact's or company's notes and when
-- (shown beside the note on tickets), and who logged each timeline entry
-- and when it was last edited.
ALTER TABLE contacts ADD COLUMN notes_updated_at timestamptz,
    ADD COLUMN notes_updated_by bigint REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE companies ADD COLUMN notes_updated_at timestamptz,
    ADD COLUMN notes_updated_by bigint REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE interactions ADD COLUMN created_by bigint REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN updated_at timestamptz;

-- +goose Down
ALTER TABLE interactions DROP COLUMN updated_at, DROP COLUMN created_by;
ALTER TABLE companies DROP COLUMN notes_updated_by, DROP COLUMN notes_updated_at;
ALTER TABLE contacts DROP COLUMN notes_updated_by, DROP COLUMN notes_updated_at;
