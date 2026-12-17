-- +goose Up
-- Each person's own email signature, added to the replies they send; a
-- mailbox can leave it out (agent_signatures=false) to keep one house style.
ALTER TABLE users ADD COLUMN signature text NOT NULL DEFAULT '';
ALTER TABLE mailboxes ADD COLUMN agent_signatures boolean NOT NULL DEFAULT true;

-- +goose Down
ALTER TABLE mailboxes DROP COLUMN agent_signatures;
ALTER TABLE users DROP COLUMN signature;
