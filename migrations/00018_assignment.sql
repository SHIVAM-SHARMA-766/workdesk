-- +goose Up

-- Who is working on a ticket or a task. Deleting a person (only possible for
-- never-joined invitations) leaves the work unassigned.
ALTER TABLE tickets ADD COLUMN assignee_id bigint REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX tickets_assignee_idx ON tickets (assignee_id) WHERE assignee_id IS NOT NULL;
ALTER TABLE issues ADD COLUMN assignee_id bigint REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX issues_assignee_idx ON issues (assignee_id) WHERE assignee_id IS NOT NULL;

-- In-app notifications, one row per person per event.
CREATE TABLE notifications (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind        text NOT NULL,                 -- ticket_assigned | issue_assigned | …
    title       text NOT NULL,
    body        text NOT NULL DEFAULT '',
    href        text NOT NULL DEFAULT '',
    actor_id    bigint REFERENCES users(id) ON DELETE SET NULL,
    read_at     timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;

-- +goose Down
DROP TABLE notifications;
DROP INDEX issues_assignee_idx;
ALTER TABLE issues DROP COLUMN assignee_id;
DROP INDEX tickets_assignee_idx;
ALTER TABLE tickets DROP COLUMN assignee_id;
