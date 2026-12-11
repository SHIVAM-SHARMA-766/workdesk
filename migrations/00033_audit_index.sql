-- +goose Up
-- The audit log filters by person, newest first.
CREATE INDEX activity_actor_idx ON activity (actor_id, id DESC);

-- +goose Down
DROP INDEX activity_actor_idx;
