-- +goose Up
-- Reply templates sit in folders (Billing, Shipping, …); '' is "no folder".
-- A folder is just the name its templates share.
ALTER TABLE reply_templates ADD COLUMN folder text NOT NULL DEFAULT '';
ALTER TABLE reply_templates ADD CONSTRAINT reply_templates_folder_len CHECK (char_length(folder) <= 60);
CREATE INDEX reply_templates_folder_idx ON reply_templates (lower(folder));

-- +goose Down
DROP INDEX reply_templates_folder_idx;
ALTER TABLE reply_templates DROP CONSTRAINT reply_templates_folder_len;
ALTER TABLE reply_templates DROP COLUMN folder;
