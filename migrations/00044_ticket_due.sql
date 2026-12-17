-- +goose Up
-- A due date someone sets on a ticket ("fix by Friday"), apart from the SLA
-- targets: it shows in lists, counts as overdue once passed and tells the
-- ticket's agent once (due_alerted, reset whenever the date changes).
ALTER TABLE tickets
    ADD COLUMN due_at timestamptz,
    ADD COLUMN due_alerted boolean NOT NULL DEFAULT false;
CREATE INDEX tickets_due_idx ON tickets (due_at) WHERE due_at IS NOT NULL;

-- +goose Down
DROP INDEX tickets_due_idx;
ALTER TABLE tickets DROP COLUMN due_alerted, DROP COLUMN due_at;
