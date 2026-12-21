-- +goose Up
-- Where new mail to an address goes besides its client: group, priority,
-- who gets it and tags (see routing.go). Ids inside are checked again when
-- used, so a group or person removed later is simply skipped.
ALTER TABLE mailboxes ADD COLUMN routing jsonb NOT NULL DEFAULT '{}';
ALTER TABLE mailbox_aliases ADD COLUMN routing jsonb NOT NULL DEFAULT '{}';

-- +goose Down
ALTER TABLE mailbox_aliases DROP COLUMN routing;
ALTER TABLE mailboxes DROP COLUMN routing;
