-- +goose Up

-- Teams of agents (L1, SOC, DevOps…). A team covers ticket projects and/or
-- groups: its members hear about new tickets there, and rules can share
-- those tickets out among the members who are available.
CREATE TABLE teams (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name         text NOT NULL,
    description  text NOT NULL DEFAULT '',
    color        text NOT NULL DEFAULT '#6366f1',
    lead_id      bigint REFERENCES users(id) ON DELETE SET NULL,
    rr_last      bigint,           -- last member given a ticket by round-robin
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX teams_name_key ON teams (lower(name));

CREATE TABLE team_members (
    team_id  bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id  bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user_idx ON team_members (user_id);

CREATE TABLE team_projects (
    team_id     bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    project_id  bigint NOT NULL REFERENCES ticket_projects(id) ON DELETE CASCADE,
    PRIMARY KEY (team_id, project_id)
);
CREATE TABLE team_groups (
    team_id   bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    group_id  bigint NOT NULL REFERENCES ticket_groups(id) ON DELETE CASCADE,
    PRIMARY KEY (team_id, group_id)
);

-- Availability: away people are skipped by round-robin and marked in pickers.
-- away_until NULL while away = until they come back.
ALTER TABLE users ADD COLUMN away boolean NOT NULL DEFAULT false,
    ADD COLUMN away_until timestamptz,
    ADD COLUMN away_note text NOT NULL DEFAULT '',
    -- per event: {"ticket_new": {"app": true, "email": false}, …}; missing = defaults
    ADD COLUMN notify_prefs jsonb NOT NULL DEFAULT '{}';

-- A notification someone wants by email only is kept (for delivery) but
-- not shown in their in-app list.
ALTER TABLE notifications ADD COLUMN in_app boolean NOT NULL DEFAULT true;

-- +goose Down
ALTER TABLE notifications DROP COLUMN in_app;
ALTER TABLE users DROP COLUMN away, DROP COLUMN away_until, DROP COLUMN away_note, DROP COLUMN notify_prefs;
DROP TABLE team_groups;
DROP TABLE team_projects;
DROP TABLE team_members;
DROP TABLE teams;
