-- +goose Up

-- Ticket projects are their own thing (like Freshdesk), not board projects.
-- 00011 pointed tickets at `projects` (boards); this moves them to
-- `ticket_projects`. A ticket can still become a board issue, by choice.
CREATE TABLE ticket_projects (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    key         text NOT NULL,
    name        text NOT NULL,
    description text NOT NULL DEFAULT '',
    color       text NOT NULL DEFAULT '#6366f1',
    archived    boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ticket_projects_key_format CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
    CONSTRAINT ticket_projects_name_len CHECK (char_length(name) BETWEEN 1 AND 100),
    CONSTRAINT ticket_projects_color_hex CHECK (color ~ '^#[0-9a-fA-F]{6}$')
);
CREATE UNIQUE INDEX ticket_projects_key_key ON ticket_projects (key);

ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_project_id_fkey;
ALTER TABLE mailboxes DROP CONSTRAINT IF EXISTS mailboxes_project_id_fkey;
ALTER TABLE ticket_groups DROP CONSTRAINT IF EXISTS ticket_groups_project_id_fkey;

-- +goose StatementBegin
DO $$
DECLARE p record; nid bigint;
BEGIN
    FOR p IN
        SELECT * FROM projects WHERE id IN (
            SELECT project_id FROM tickets WHERE project_id IS NOT NULL
            UNION SELECT project_id FROM mailboxes WHERE project_id IS NOT NULL
            UNION SELECT project_id FROM ticket_groups)
        ORDER BY id
    LOOP
        INSERT INTO ticket_projects (key, name, description, color, archived, created_at)
        VALUES (p.key, p.name, CASE WHEN p.description LIKE 'Tickets from %' THEN '' ELSE p.description END, p.color, p.archived, p.created_at)
        RETURNING id INTO nid;
        UPDATE tickets SET project_id = nid WHERE project_id = p.id;
        UPDATE mailboxes SET project_id = nid WHERE project_id = p.id;
        UPDATE ticket_groups SET project_id = nid WHERE project_id = p.id;
        UPDATE automation_rules SET actions = (
            SELECT jsonb_agg(CASE WHEN a->>'type' = 'set_project' AND a->>'value' = p.id::text
                                  THEN jsonb_set(a, '{value}', to_jsonb(nid::text)) ELSE a END)
            FROM jsonb_array_elements(actions) a)
        WHERE actions @> '[{"type":"set_project"}]';
        -- Board projects that 00011 made only to hold tickets go away when empty.
        IF p.description LIKE 'Tickets from %' AND NOT EXISTS (SELECT 1 FROM issues WHERE project_id = p.id) THEN
            DELETE FROM projects WHERE id = p.id;
        END IF;
    END LOOP;
END $$;
-- +goose StatementEnd

ALTER TABLE tickets ADD CONSTRAINT tickets_project_id_fkey FOREIGN KEY (project_id) REFERENCES ticket_projects(id) ON DELETE SET NULL;
ALTER TABLE mailboxes ADD CONSTRAINT mailboxes_project_id_fkey FOREIGN KEY (project_id) REFERENCES ticket_projects(id) ON DELETE SET NULL;
ALTER TABLE ticket_groups ADD CONSTRAINT ticket_groups_project_id_fkey FOREIGN KEY (project_id) REFERENCES ticket_projects(id) ON DELETE CASCADE;

-- +goose Down
ALTER TABLE tickets DROP CONSTRAINT tickets_project_id_fkey;
ALTER TABLE mailboxes DROP CONSTRAINT mailboxes_project_id_fkey;
ALTER TABLE ticket_groups DROP CONSTRAINT ticket_groups_project_id_fkey;
UPDATE tickets SET project_id = NULL;
UPDATE mailboxes SET project_id = NULL;
DELETE FROM ticket_groups;
DROP TABLE ticket_projects;
ALTER TABLE tickets ADD CONSTRAINT tickets_project_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE mailboxes ADD CONSTRAINT mailboxes_project_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE ticket_groups ADD CONSTRAINT ticket_groups_project_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;
