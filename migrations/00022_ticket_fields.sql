-- +goose Up

-- Ticket fields set up in Settings: the built-in Type plus custom fields.
-- Values live on the ticket as JSON keyed by field id; dropdown values are
-- choice ids, so renaming a choice never rewrites tickets.
CREATE TABLE ticket_fields (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    system_key          text UNIQUE,              -- 'type' for the built-in Type field
    label               text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
    kind                text NOT NULL CHECK (kind IN ('text', 'paragraph', 'number', 'date', 'checkbox', 'dropdown', 'multi')),
    choices             jsonb NOT NULL DEFAULT '[]', -- [{"id":"c1","label":"Incident"}]
    help                text NOT NULL DEFAULT '',
    required_on_resolve boolean NOT NULL DEFAULT false,
    in_filters          boolean NOT NULL DEFAULT true,
    project_ids         bigint[],                 -- NULL = every ticket project
    position            int NOT NULL DEFAULT 0,
    archived            boolean NOT NULL DEFAULT false,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ticket_fields_label_key ON ticket_fields (lower(label)) WHERE NOT archived;

INSERT INTO ticket_fields (system_key, label, kind, choices, help, position) VALUES
('type', 'Type', 'dropdown',
 '[{"id":"question","label":"Question"},{"id":"incident","label":"Incident"},{"id":"problem","label":"Problem"},{"id":"request","label":"Service request"},{"id":"feature","label":"Feature request"}]',
 'What kind of ticket this is.', 0);

ALTER TABLE tickets ADD COLUMN fields jsonb NOT NULL DEFAULT '{}';
CREATE INDEX tickets_fields_idx ON tickets USING gin (fields);

-- +goose Down
DROP INDEX tickets_fields_idx;
ALTER TABLE tickets DROP COLUMN fields;
DROP TABLE ticket_fields;
