-- +goose Up

-- A team can hand new tickets it covers to its members in turn.
ALTER TABLE teams ADD COLUMN auto_assign boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE teams DROP COLUMN auto_assign;
