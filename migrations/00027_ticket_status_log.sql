-- +goose Up
-- Every status a ticket passes through, for reports (resolved, reopened,
-- backlog over time). Kept by a trigger so every path that changes status —
-- agents, rules, scenarios, inbound mail reopening, auto-resolve — is caught.
CREATE TABLE ticket_status_log (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id   bigint NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    from_status text,
    to_status   text NOT NULL,
    at          timestamptz NOT NULL DEFAULT now(),
    -- Who had the ticket when it changed (credit for resolving).
    assignee_id bigint REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX ticket_status_log_ticket_idx ON ticket_status_log (ticket_id, at);
CREATE INDEX ticket_status_log_at_idx ON ticket_status_log (at);

-- History so far: created as new, each status change the activity log kept,
-- then the current status (if the activity log missed the last change).
INSERT INTO ticket_status_log (ticket_id, from_status, to_status, at, assignee_id)
SELECT ticket_id, prev, to_status, at, assignee_id FROM (
    SELECT ticket_id, to_status, at, assignee_id,
           lag(to_status) OVER (PARTITION BY ticket_id ORDER BY at, ord) AS prev
    FROM (
        SELECT id AS ticket_id, 'new' AS to_status, created_at AS at, assignee_id, 0 AS ord FROM tickets
        UNION ALL
        SELECT a.entity_id, a.data->>'status', greatest(a.at, t.created_at), t.assignee_id, 1
        FROM activity a JOIN tickets t ON t.id = a.entity_id
        WHERE a.entity_type = 'ticket' AND a.action = 'updated'
          AND a.data->>'status' IN ('new','open','pending','snoozed','resolved','closed','spam')
        UNION ALL
        SELECT id, status, greatest(status_changed_at, created_at), assignee_id, 2 FROM tickets
    ) steps
) h
WHERE prev IS DISTINCT FROM to_status;

-- +goose StatementBegin
CREATE FUNCTION tickets_status_log() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO ticket_status_log (ticket_id, from_status, to_status, at, assignee_id)
        VALUES (NEW.id, NULL, NEW.status, NEW.created_at, NEW.assignee_id);
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO ticket_status_log (ticket_id, from_status, to_status, at, assignee_id)
        VALUES (NEW.id, OLD.status, NEW.status, now(), NEW.assignee_id);
    END IF;
    RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER tickets_status_log AFTER INSERT OR UPDATE OF status ON tickets
    FOR EACH ROW EXECUTE FUNCTION tickets_status_log();

-- +goose Down
DROP TRIGGER IF EXISTS tickets_status_log ON tickets;
DROP FUNCTION IF EXISTS tickets_status_log();
DROP TABLE IF EXISTS ticket_status_log;
