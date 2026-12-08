-- +goose Up

-- Tickets belong to a project (the same projects that own boards), and
-- within a project to an optional group: "GitHub", "Security", "Acme"…
-- Each mailbox feeds one project; a project needs no mailbox.
CREATE TABLE ticket_groups (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id  bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        text NOT NULL,
    color       text NOT NULL DEFAULT '#64748b',
    description text NOT NULL DEFAULT '',
    position    int NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ticket_groups_name_len CHECK (char_length(name) BETWEEN 1 AND 60),
    CONSTRAINT ticket_groups_color_hex CHECK (color ~ '^#[0-9a-fA-F]{6}$')
);
CREATE UNIQUE INDEX ticket_groups_name_key ON ticket_groups (project_id, lower(name));

ALTER TABLE mailboxes ADD COLUMN project_id bigint REFERENCES projects(id) ON DELETE SET NULL;

ALTER TABLE tickets
    ADD COLUMN project_id bigint REFERENCES projects(id) ON DELETE SET NULL,
    ADD COLUMN group_id   bigint REFERENCES ticket_groups(id) ON DELETE SET NULL;
CREATE INDEX tickets_project_idx ON tickets (project_id, group_id, last_message_at DESC);

-- Rules can match when any condition holds, not only all of them.
ALTER TABLE automation_rules ADD COLUMN match_any boolean NOT NULL DEFAULT false;

-- Mailboxes made before projects existed: give each one a project named
-- after it (key from the name, e.g. DEV2OPS), and move its tickets in.
-- +goose StatementBegin
DO $$
DECLARE mb record; pid bigint; n int; k text; base text;
BEGIN
    FOR mb IN SELECT id, email, display_name FROM mailboxes WHERE project_id IS NULL ORDER BY id LOOP
        base := left(regexp_replace(upper(split_part(coalesce(nullif(mb.display_name, ''), split_part(mb.email, '@', 1)), ' ', 1)), '[^A-Z0-9]', '', 'g'), 8);
        IF base !~ '^[A-Z]' THEN base := left('P' || base, 8); END IF;
        IF length(base) < 2 THEN base := base || 'X'; END IF;
        k := base; n := 1;
        WHILE EXISTS (SELECT 1 FROM projects WHERE key = k) LOOP
            n := n + 1;
            k := base || n;
        END LOOP;
        INSERT INTO projects (key, name, description, color)
        VALUES (k, left(coalesce(nullif(mb.display_name, ''), split_part(mb.email, '@', 1)), 100),
                'Tickets from ' || mb.email, '#6366f1')
        RETURNING id INTO pid;
        INSERT INTO board_columns (project_id, name, category, position, wip_limit)
        VALUES (pid, 'Backlog', 'todo', 0, NULL), (pid, 'To do', 'todo', 1, NULL), (pid, 'In progress', 'doing', 2, 3),
               (pid, 'Review', 'doing', 3, NULL), (pid, 'Done', 'done', 4, NULL);
        UPDATE mailboxes SET project_id = pid WHERE id = mb.id;
        UPDATE tickets SET project_id = pid WHERE mailbox_id = mb.id;
    END LOOP;
END $$;
-- +goose StatementEnd

-- +goose Down
ALTER TABLE automation_rules DROP COLUMN match_any;
DROP INDEX tickets_project_idx;
ALTER TABLE tickets DROP COLUMN group_id, DROP COLUMN project_id;
ALTER TABLE mailboxes DROP COLUMN project_id;
DROP TABLE ticket_groups;
