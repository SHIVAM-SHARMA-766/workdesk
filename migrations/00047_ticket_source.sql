-- +goose Up
-- Where a ticket came from: an email the customer sent, a new email an agent
-- sent out, or something an agent logged by hand (a phone call, a chat, a
-- visit). Older tickets are filled in from their first message.
ALTER TABLE tickets
    ADD COLUMN source text NOT NULL DEFAULT 'email'
    CHECK (source IN ('email', 'outbound', 'phone', 'chat', 'in_person', 'other'));
UPDATE tickets t SET source = 'outbound'
 WHERE (SELECT m.direction FROM messages m
         WHERE m.ticket_id = t.id AND m.direction IN ('in', 'out')
         ORDER BY m.sent_at, m.id LIMIT 1) = 'out';

-- +goose Down
ALTER TABLE tickets DROP COLUMN source;
