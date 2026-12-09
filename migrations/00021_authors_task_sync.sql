-- +goose Up

-- Who wrote it: comments on tasks, and notes / replies on tickets.
ALTER TABLE issue_comments ADD COLUMN author_id bigint REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN author_id bigint REFERENCES users(id) ON DELETE SET NULL;
-- A ticket note copied from a comment on a linked task.
ALTER TABLE messages ADD COLUMN from_issue_id bigint REFERENCES issues(id) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE messages DROP COLUMN from_issue_id;
ALTER TABLE messages DROP COLUMN author_id;
ALTER TABLE issue_comments DROP COLUMN author_id;
