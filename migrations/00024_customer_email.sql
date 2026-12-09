-- +goose Up

-- Emails sent to customers on ticket events. Each event has a default
-- template; each mailbox uses it, its own, or none. All start off so that
-- turning the feature on is a deliberate choice.
CREATE TABLE notification_templates (
    event       text PRIMARY KEY CHECK (event IN ('ack', 'resolved', 'closed')),
    enabled     boolean NOT NULL DEFAULT false,
    subject     text NOT NULL,
    body        text NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO notification_templates (event, subject, body) VALUES
('ack', 'We received your request: {{ticket.subject}} [#{{ticket.id}}]',
 E'Hi {{requester.first_name}},\n\nThank you for writing to us. Your request has been received and logged as ticket #{{ticket.id}}.\n\nOur team will get back to you as soon as possible. If you have more details to add, simply reply to this email.\n\nRegards,\n{{mailbox.name}}'),
('resolved', 'Your request has been resolved: {{ticket.subject}} [#{{ticket.id}}]',
 E'Hi {{requester.first_name}},\n\nWe have marked your request #{{ticket.id}} as resolved.\n\nIf anything is still not right, just reply to this email and the ticket will open again.\n\nRegards,\n{{mailbox.name}}'),
('closed', 'Your request is closed: {{ticket.subject}} [#{{ticket.id}}]',
 E'Hi {{requester.first_name}},\n\nYour request #{{ticket.id}} is now closed. Thank you for contacting us.\n\nIf you need anything else, reply to this email or write to us again.\n\nRegards,\n{{mailbox.name}}');

CREATE TABLE mailbox_notifications (
    mailbox_id  bigint NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    event       text NOT NULL REFERENCES notification_templates(event),
    mode        text NOT NULL CHECK (mode IN ('default', 'custom', 'off')),
    subject     text NOT NULL DEFAULT '',
    body        text NOT NULL DEFAULT '',
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (mailbox_id, event)
);

-- The send queue: one row per ticket event, delivered by the runner.
CREATE TABLE customer_notices (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id   bigint NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    event       text NOT NULL,
    state       text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'skipped', 'failed')),
    attempts    int NOT NULL DEFAULT 0,
    note        text NOT NULL DEFAULT '',
    message_id  bigint REFERENCES messages(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    sent_at     timestamptz
);
CREATE UNIQUE INDEX customer_notices_one_ack ON customer_notices (ticket_id) WHERE event = 'ack';
CREATE INDEX customer_notices_pending ON customer_notices (id) WHERE state = 'pending';

-- '' an ordinary message; 'notice' an automatic email we sent; 'bounce' a
-- delivery-failure report.
ALTER TABLE messages ADD COLUMN kind text NOT NULL DEFAULT '', ADD COLUMN bounce jsonb;

-- Addresses that bounced. Cleared (not deleted) when someone fixes them.
CREATE TABLE bounced_addresses (
    email        text PRIMARY KEY,
    reason       text NOT NULL DEFAULT '',
    status       text NOT NULL DEFAULT '',
    bounces      int NOT NULL DEFAULT 1,
    first_at     timestamptz NOT NULL DEFAULT now(),
    last_at      timestamptz NOT NULL DEFAULT now(),
    ticket_id    bigint REFERENCES tickets(id) ON DELETE SET NULL,
    cleared_at   timestamptz,
    cleared_by   bigint REFERENCES users(id) ON DELETE SET NULL
);

-- +goose Down
DROP TABLE bounced_addresses;
ALTER TABLE messages DROP COLUMN kind, DROP COLUMN bounce;
DROP TABLE customer_notices;
DROP TABLE mailbox_notifications;
DROP TABLE notification_templates;
