-- +goose Up
-- Canvas, the journal and the web clipper became optional modules, off on a
-- new workspace. A workspace that already has people keeps them on, unless
-- an admin already switched one off.
INSERT INTO app_settings (key, value)
SELECT k, 'true'::jsonb FROM unnest(ARRAY['canvas_enabled', 'journal_enabled', 'clipper_enabled']) AS k
WHERE EXISTS (SELECT 1 FROM users)
ON CONFLICT (key) DO NOTHING;

-- +goose Down
SELECT 1;
