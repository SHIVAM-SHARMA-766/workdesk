-- +goose Up
-- Rules run on an incoming email (as before), on a ticket update, or on a
-- schedule. Update rules list the events they react to and who must have
-- caused them; time rules fire once per ticket until their conditions stop
-- matching (automation_runs keeps that memory).
ALTER TABLE automation_rules
    ADD COLUMN trigger   text  NOT NULL DEFAULT 'email' CHECK (trigger IN ('email', 'update', 'time')),
    ADD COLUMN events    jsonb NOT NULL DEFAULT '[]',
    ADD COLUMN performer text  NOT NULL DEFAULT 'any' CHECK (performer IN ('any', 'agent', 'customer', 'system'));

CREATE TABLE automation_runs (
    rule_id   bigint      NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
    ticket_id bigint      NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    fired_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (rule_id, ticket_id)
);
CREATE INDEX automation_runs_ticket_idx ON automation_runs (ticket_id);

-- When the status last changed: "pending for 3 days" and similar conditions.
-- A trigger keeps it right whichever code path changes the status.
ALTER TABLE tickets ADD COLUMN status_changed_at timestamptz;
UPDATE tickets SET status_changed_at = updated_at;
ALTER TABLE tickets ALTER COLUMN status_changed_at SET NOT NULL, ALTER COLUMN status_changed_at SET DEFAULT now();

-- +goose StatementBegin
CREATE FUNCTION tickets_status_changed() RETURNS trigger AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        NEW.status_changed_at := now();
    END IF;
    RETURN NEW;
END
$$ LANGUAGE plpgsql;
-- +goose StatementEnd
CREATE TRIGGER tickets_status_changed BEFORE UPDATE OF status ON tickets
    FOR EACH ROW EXECUTE FUNCTION tickets_status_changed();

-- Emails written in a rule ("Email the requester") use the customer email
-- queue, so every safety check of customer notifications applies.
ALTER TABLE customer_notices
    ADD COLUMN subject text   NOT NULL DEFAULT '',
    ADD COLUMN body    text   NOT NULL DEFAULT '',
    ADD COLUMN rule_id bigint REFERENCES automation_rules(id) ON DELETE SET NULL;

-- Scenarios: named sets of actions an agent runs on a ticket in one click.
-- owner_id NULL = shared with everyone; otherwise personal.
CREATE TABLE scenarios (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    description  text        NOT NULL DEFAULT '' CHECK (char_length(description) <= 300),
    actions      jsonb       NOT NULL DEFAULT '[]',
    owner_id     bigint      REFERENCES users(id) ON DELETE CASCADE,
    position     int         NOT NULL DEFAULT 0,
    uses         bigint      NOT NULL DEFAULT 0,
    last_used_at timestamptz,
    created_by   bigint      REFERENCES users(id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scenarios_owner_idx ON scenarios (owner_id);

-- +goose Down
DROP TABLE scenarios;
ALTER TABLE customer_notices DROP COLUMN rule_id, DROP COLUMN body, DROP COLUMN subject;
DROP TRIGGER tickets_status_changed ON tickets;
DROP FUNCTION tickets_status_changed();
ALTER TABLE tickets DROP COLUMN status_changed_at;
DROP TABLE automation_runs;
ALTER TABLE automation_rules DROP COLUMN performer, DROP COLUMN events, DROP COLUMN trigger;
