-- +goose Up

-- Who did it: filled from the signed-in person on every new activity row
-- (NULL for jobs, rules and rows from before this migration).
ALTER TABLE activity ADD COLUMN actor_id bigint REFERENCES users(id) ON DELETE SET NULL;

-- Reporter (who raised the task), the epic it belongs to, and story points.
-- Epics are issues of type 'epic'; epic_id is separate from parent_id
-- (subtasks), and subtasks follow their parent's epic.
ALTER TABLE issues
    ADD COLUMN reporter_id  bigint REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN epic_id      bigint REFERENCES issues(id) ON DELETE SET NULL,
    ADD COLUMN story_points numeric(5,1) CHECK (story_points IS NULL OR (story_points >= 0 AND story_points <= 999)),
    ADD CONSTRAINT issues_epic_not_self CHECK (epic_id IS NULL OR epic_id <> id);
CREATE INDEX issues_epic_idx ON issues (epic_id) WHERE epic_id IS NOT NULL;

-- Before this, the only way to group work under an epic was to make it a
-- subtask of one. Those become issues in the epic.
UPDATE issues c SET epic_id = CASE WHEN c.type <> 'epic' THEN c.parent_id END, parent_id = NULL
FROM issues p WHERE c.parent_id = p.id AND p.type = 'epic';

-- Files attached to a task (also used for images pasted into its description
-- or comments). Blobs live in the shared content-addressed file store.
CREATE TABLE issue_attachments (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    issue_id      bigint NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    file_sha256   text NOT NULL REFERENCES files(sha256),
    filename      text NOT NULL,
    content_type  text NOT NULL,
    size          bigint NOT NULL,
    uploaded_by   bigint REFERENCES users(id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT issue_attachments_name_len CHECK (char_length(filename) BETWEEN 1 AND 200)
);
CREATE INDEX issue_attachments_issue_idx ON issue_attachments (issue_id, id);

-- +goose Down
DROP TABLE issue_attachments;
DROP INDEX issues_epic_idx;
ALTER TABLE issues DROP CONSTRAINT issues_epic_not_self,
    DROP COLUMN story_points, DROP COLUMN epic_id, DROP COLUMN reporter_id;
ALTER TABLE activity DROP COLUMN actor_id;
