-- +goose Up

-- What the workspace decides about each notification (Settings →
-- Notifications): the default for people who have not chosen, or, when
-- locked, the answer for everyone. No row: the built-in default.
CREATE TABLE notify_rules (
    event        text PRIMARY KEY,
    app          boolean NOT NULL,
    email        boolean NOT NULL,
    app_locked   boolean NOT NULL DEFAULT false,
    email_locked boolean NOT NULL DEFAULT false,
    updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Changing one switch on Profile used to store a full copy of all of them.
-- Keep only what differs from the built-in defaults, so the rest follows the
-- workspace. What each person gets today stays exactly the same.
UPDATE users u SET notify_prefs = coalesce((
    SELECT jsonb_object_agg(event, chosen) FROM (
        SELECT e.key AS event, jsonb_object_agg(c.key, c.value) AS chosen
        FROM jsonb_each(u.notify_prefs) e, jsonb_each(e.value) c
        WHERE c.value <> to_jsonb(NOT (e.key = 'ticket_new' AND c.key = 'email'))
        GROUP BY e.key) kept), '{}')
WHERE u.notify_prefs <> '{}';

-- +goose Down
DROP TABLE notify_rules;
