-- +goose Up

CREATE TABLE projects (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    key          text NOT NULL,                 -- short prefix for issue ids, e.g. WD -> WD-12
    name         text NOT NULL,
    description  text NOT NULL DEFAULT '',
    color        text NOT NULL DEFAULT '#6366f1',
    archived     boolean NOT NULL DEFAULT false,
    issue_seq    int NOT NULL DEFAULT 0,        -- last issue number handed out
    created_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT projects_key_format CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
    CONSTRAINT projects_name_len CHECK (char_length(name) BETWEEN 1 AND 100),
    CONSTRAINT projects_color_hex CHECK (color ~ '^#[0-9a-fA-F]{6}$')
);
CREATE UNIQUE INDEX projects_key_key ON projects (key);

-- Board columns. category drives behaviour: 'done' columns stamp completed_at.
CREATE TABLE board_columns (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id  bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        text NOT NULL,
    category    text NOT NULL DEFAULT 'todo' CHECK (category IN ('todo','doing','done')),
    position    int NOT NULL DEFAULT 0,
    wip_limit   int CHECK (wip_limit IS NULL OR wip_limit > 0),
    CONSTRAINT board_columns_name_len CHECK (char_length(name) BETWEEN 1 AND 40)
);
CREATE INDEX board_columns_project_idx ON board_columns (project_id, position);

CREATE TABLE sprints (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id  bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        text NOT NULL,
    goal        text NOT NULL DEFAULT '',
    starts_on   date,
    ends_on     date,
    state       text NOT NULL DEFAULT 'planned' CHECK (state IN ('planned','active','closed')),
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT sprints_dates CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX sprints_project_idx ON sprints (project_id, state);
-- At most one active sprint per project.
CREATE UNIQUE INDEX sprints_one_active ON sprints (project_id) WHERE state = 'active';

CREATE TABLE issues (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id       bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    number           int NOT NULL,
    parent_id        bigint REFERENCES issues(id) ON DELETE CASCADE, -- subtasks
    type             text NOT NULL DEFAULT 'task' CHECK (type IN ('task','bug','story','epic','chore')),
    title            text NOT NULL,
    description      text NOT NULL DEFAULT '',  -- Markdown
    column_id        bigint NOT NULL REFERENCES board_columns(id),
    position         double precision NOT NULL DEFAULT 0, -- order within a column (fractional)
    priority         text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
    due_date         date,
    estimate_hours   numeric(6,2) CHECK (estimate_hours IS NULL OR estimate_hours >= 0),
    sprint_id        bigint REFERENCES sprints(id) ON DELETE SET NULL,
    completed_at     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    search           tsvector GENERATED ALWAYS AS (
                       setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
                       setweight(to_tsvector('simple', left(coalesce(description, ''), 100000)), 'B')
                     ) STORED,
    CONSTRAINT issues_title_len CHECK (char_length(title) BETWEEN 1 AND 300),
    UNIQUE (project_id, number)
);
CREATE INDEX issues_board_idx ON issues (column_id, position);
CREATE INDEX issues_parent_idx ON issues (parent_id);
CREATE INDEX issues_sprint_idx ON issues (sprint_id);
CREATE INDEX issues_due_idx ON issues (due_date) WHERE due_date IS NOT NULL AND completed_at IS NULL;
CREATE INDEX issues_search_idx ON issues USING gin (search);

CREATE TABLE issue_checklist (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    issue_id  bigint NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    text      text NOT NULL,
    done      boolean NOT NULL DEFAULT false,
    position  int NOT NULL DEFAULT 0,
    CONSTRAINT issue_checklist_text_len CHECK (char_length(text) BETWEEN 1 AND 300)
);
CREATE INDEX issue_checklist_issue_idx ON issue_checklist (issue_id, position);

CREATE TABLE issue_comments (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    issue_id    bigint NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    body        text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX issue_comments_issue_idx ON issue_comments (issue_id, created_at);

-- Time tracking for tickets and issues. ended_at NULL = timer running.
CREATE TABLE time_entries (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity_type  text NOT NULL CHECK (entity_type IN ('ticket','issue')),
    entity_id    bigint NOT NULL,
    started_at   timestamptz NOT NULL,
    ended_at     timestamptz,
    note         text NOT NULL DEFAULT '',
    created_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT time_entries_order CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX time_entries_entity_idx ON time_entries (entity_type, entity_id, started_at DESC);
CREATE INDEX time_entries_started_idx ON time_entries (started_at DESC);
-- Only one running timer at a time.
CREATE UNIQUE INDEX time_entries_one_running ON time_entries ((true)) WHERE ended_at IS NULL;

-- +goose Down
DROP TABLE time_entries;
DROP TABLE issue_comments;
DROP TABLE issue_checklist;
DROP TABLE issues;
DROP TABLE sprints;
DROP TABLE board_columns;
DROP TABLE projects;
