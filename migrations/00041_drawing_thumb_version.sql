-- +goose Up
-- A thumbnail records which first page, at which version, it shows, so the
-- list can tell a stale picture (or a missing one) and draw it again.
ALTER TABLE drawings ADD COLUMN thumb_page_id bigint, ADD COLUMN thumb_version int;
-- How many shapes a page has, without reading the scene (the list needs it
-- for every drawing; scenes can be megabytes).
ALTER TABLE drawing_pages ADD COLUMN element_count int
    GENERATED ALWAYS AS (coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(scene->'elements') = 'array' THEN scene->'elements' END), 0)) STORED;

-- +goose Down
ALTER TABLE drawing_pages DROP COLUMN element_count;
ALTER TABLE drawings DROP COLUMN thumb_page_id, DROP COLUMN thumb_version;
