-- +goose Up

-- Saved views ("My views") belong to the person who made them.
ALTER TABLE saved_views ADD COLUMN user_id bigint REFERENCES users(id) ON DELETE CASCADE;
UPDATE saved_views SET user_id = (SELECT min(id) FROM users);
DELETE FROM saved_views WHERE user_id IS NULL;
ALTER TABLE saved_views ALTER COLUMN user_id SET NOT NULL;
CREATE INDEX saved_views_user_idx ON saved_views (user_id, position);

-- The journal is private: every page in the journal space has an owner, and
-- each person gets their own page per day.
ALTER TABLE pages ADD COLUMN owner_id bigint REFERENCES users(id) ON DELETE CASCADE;
UPDATE pages SET owner_id = (SELECT min(id) FROM users)
WHERE space_id IN (SELECT id FROM spaces WHERE kind = 'journal');
DROP INDEX pages_daily_key;
CREATE UNIQUE INDEX pages_daily_key ON pages (owner_id, daily_date) WHERE daily_date IS NOT NULL;

-- +goose Down
DROP INDEX pages_daily_key;
CREATE UNIQUE INDEX pages_daily_key ON pages (daily_date) WHERE daily_date IS NOT NULL;
ALTER TABLE pages DROP COLUMN owner_id;
DROP INDEX saved_views_user_idx;
ALTER TABLE saved_views DROP COLUMN user_id;
