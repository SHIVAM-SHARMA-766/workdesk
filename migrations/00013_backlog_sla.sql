-- +goose Up
-- Mail imported from before a mailbox was connected is backlog: no response
-- target, so it does not flood "Overdue" the moment a mailbox is added.
UPDATE tickets t SET sla_due_at = NULL
FROM mailboxes m
WHERE m.id = t.mailbox_id AND t.sla_due_at IS NOT NULL AND t.created_at < m.created_at;

-- +goose Down
SELECT 1;
