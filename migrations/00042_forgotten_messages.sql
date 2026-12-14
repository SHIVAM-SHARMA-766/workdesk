-- +goose Up
-- Mail whose ticket was removed on purpose (test data cleanup). Sync treats
-- these Message-IDs as already seen, so a full resync of the mailbox does not
-- bring the tickets back.
CREATE TABLE forgotten_messages (
    mailbox_id   bigint NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    message_id   text NOT NULL,
    forgotten_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (mailbox_id, message_id)
);

-- +goose Down
DROP TABLE forgotten_messages;
