-- +goose Up
-- People told about a ticket's replies, notes, status and assignment.
CREATE TABLE ticket_watchers (
    ticket_id  bigint NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_by   bigint REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (ticket_id, user_id)
);
CREATE INDEX ticket_watchers_user_idx ON ticket_watchers (user_id);

-- +goose Down
DROP TABLE ticket_watchers;
