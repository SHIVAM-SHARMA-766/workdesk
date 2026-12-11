-- +goose Up
-- Bcc recipients of mail sent from workdesk (never in the headers; kept so
-- the team can see who was copied). Forwards are messages with kind
-- 'forward'; answers to them arrive with kind 'forward_reply'.
ALTER TABLE messages ADD COLUMN bcc_addrs jsonb NOT NULL DEFAULT '[]';

-- +goose Down
ALTER TABLE messages DROP COLUMN bcc_addrs;
