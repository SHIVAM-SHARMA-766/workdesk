-- +goose Up
-- Custom statuses: an admin's own statuses ("In progress", "Waiting on
-- vendor"), each behaving like a built-in one (open or pending) so views,
-- notices and reports keep working on tickets.status; tickets.status_id
-- names the custom one. sla: 'base' follows the built-in status, 'pause'
-- stops the SLA clocks, 'run' keeps them going.
CREATE TABLE ticket_statuses (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
    base       text NOT NULL CHECK (base IN ('open', 'pending')),
    color      text NOT NULL DEFAULT '#64748b',
    sla        text NOT NULL DEFAULT 'base' CHECK (sla IN ('base', 'pause', 'run')),
    position   int NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ticket_statuses_name ON ticket_statuses (lower(name));

ALTER TABLE tickets ADD COLUMN status_id bigint REFERENCES ticket_statuses(id) ON DELETE SET NULL;
CREATE INDEX tickets_status_id ON tickets (status_id) WHERE status_id IS NOT NULL;

-- Keeps the pair consistent on every path: picking a custom status sets its
-- built-in one; a change to another built-in status (a customer reply
-- reopening, a snooze, a rule, resolving) leaves the custom status, while a
-- change that still matches it (its type was edited) keeps it.
-- +goose StatementBegin
CREATE FUNCTION tickets_status_pair() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.status_id IS DISTINCT FROM OLD.status_id) THEN
        NEW.status := (SELECT base FROM ticket_statuses WHERE id = NEW.status_id);
    ELSIF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status_id IS NOT NULL
          AND NEW.status IS DISTINCT FROM (SELECT base FROM ticket_statuses WHERE id = NEW.status_id) THEN
        NEW.status_id := NULL;
    END IF;
    RETURN NEW;
END $$;
-- +goose StatementEnd
-- Named to fire before tickets_status_changed (same-kind triggers run by name),
-- so that one sees the final status.
CREATE TRIGGER tickets_a_status_pair BEFORE INSERT OR UPDATE OF status, status_id ON tickets
    FOR EACH ROW EXECUTE FUNCTION tickets_status_pair();

-- +goose Down
DROP TRIGGER tickets_a_status_pair ON tickets;
DROP FUNCTION tickets_status_pair();
ALTER TABLE tickets DROP COLUMN status_id;
DROP TABLE ticket_statuses;
