-- +goose Up

-- Round-robin assignment by rule: who got the last ticket from this rule.
ALTER TABLE automation_rules ADD COLUMN rr_last bigint REFERENCES users(id) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE automation_rules DROP COLUMN rr_last;
