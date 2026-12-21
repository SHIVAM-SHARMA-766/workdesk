-- +goose Up
-- One email often reaches several of our mailboxes (support@ with sales@ in
-- Cc). Finding its other copies looks messages up by Message-ID alone.
CREATE INDEX messages_msgid_idx ON messages (message_id) WHERE message_id IS NOT NULL;

-- +goose Down
DROP INDEX messages_msgid_idx;
