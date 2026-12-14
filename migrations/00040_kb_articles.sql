-- +goose Up
-- Knowledge base as a help centre: articles are drafts until published (only
-- published ones are offered in replies), and categories (spaces) get a
-- one-line description.
ALTER TABLE pages ADD COLUMN published_at timestamptz;
-- Everything already shared was in use as-is, so it starts published.
UPDATE pages SET published_at = updated_at
 WHERE owner_id IS NULL AND space_id IN (SELECT id FROM spaces WHERE kind = 'normal');
ALTER TABLE spaces ADD COLUMN description text NOT NULL DEFAULT ''
    CONSTRAINT spaces_description_len CHECK (char_length(description) <= 300);
-- The first category was called "Notes", which reads as a personal notebook.
UPDATE spaces SET name = 'General' WHERE key = 'notes' AND name = 'Notes' AND kind = 'normal';

-- +goose Down
UPDATE spaces SET name = 'Notes' WHERE key = 'notes' AND name = 'General' AND kind = 'normal';
ALTER TABLE spaces DROP COLUMN description;
ALTER TABLE pages DROP COLUMN published_at;
