-- +goose Up
-- A saved view can be shared: with everyone, or with chosen teams.
ALTER TABLE saved_views ADD COLUMN visibility text NOT NULL DEFAULT 'me'
    CHECK (visibility IN ('me', 'everyone', 'teams'));
CREATE TABLE saved_view_teams (
    view_id bigint NOT NULL REFERENCES saved_views(id) ON DELETE CASCADE,
    team_id bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    PRIMARY KEY (view_id, team_id)
);
CREATE INDEX saved_view_teams_team_idx ON saved_view_teams (team_id);

-- +goose Down
DROP TABLE saved_view_teams;
ALTER TABLE saved_views DROP COLUMN visibility;
