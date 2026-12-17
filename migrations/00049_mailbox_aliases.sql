-- +goose Up
-- Aliases: other addresses that deliver into a mailbox (billing@, a client's
-- own support address). Mail to an alias goes to its client, and the ticket's
-- replies and automatic emails go out from that alias (tickets.reply_from).
CREATE TABLE mailbox_aliases (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mailbox_id   bigint NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    email        text NOT NULL,
    display_name text NOT NULL DEFAULT '',
    project_id   bigint REFERENCES ticket_projects(id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mailbox_aliases_email_idx ON mailbox_aliases (lower(email));
CREATE INDEX mailbox_aliases_mailbox_idx ON mailbox_aliases (mailbox_id);

-- '' = the mailbox's own address.
ALTER TABLE tickets ADD COLUMN reply_from text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE tickets DROP COLUMN reply_from;
DROP TABLE mailbox_aliases;
