-- +goose Up

-- Gmail's own tab (primary/promotions/social/updates/forums), read at sync
-- time so rules can use it; non-primary mail counts as automated.
ALTER TABLE messages
    ADD COLUMN gmail_category text NOT NULL DEFAULT '',
    -- RFC 2369 / 8058 unsubscribe info, so newsletters get an Unsubscribe button.
    ADD COLUMN list_unsubscribe text NOT NULL DEFAULT '',
    ADD COLUMN list_unsubscribe_post boolean NOT NULL DEFAULT false;
ALTER TABLE tickets ADD COLUMN category text NOT NULL DEFAULT '';

-- Per-group policies: a response target that overrides the priority-based
-- one (NULL = use priority, 0 = no target), and auto-resolve after N quiet days.
ALTER TABLE ticket_groups
    ADD COLUMN sla_hours int CHECK (sla_hours IS NULL OR sla_hours BETWEEN 0 AND 2160),
    ADD COLUMN auto_resolve_days int CHECK (auto_resolve_days IS NULL OR auto_resolve_days BETWEEN 1 AND 365);

-- +goose Down
ALTER TABLE ticket_groups DROP COLUMN auto_resolve_days, DROP COLUMN sla_hours;
ALTER TABLE tickets DROP COLUMN category;
ALTER TABLE messages DROP COLUMN list_unsubscribe_post, DROP COLUMN list_unsubscribe, DROP COLUMN gmail_category;
