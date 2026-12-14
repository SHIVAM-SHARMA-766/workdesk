-- +goose Up

-- A new workspace acknowledges new customer mail by default. Existing
-- workspaces keep what they chose. Mail sent before a mailbox was connected is
-- never acknowledged.
UPDATE notification_templates SET enabled = true
WHERE event = 'ack' AND NOT EXISTS (SELECT 1 FROM users);

-- +goose Down
SELECT 1;
