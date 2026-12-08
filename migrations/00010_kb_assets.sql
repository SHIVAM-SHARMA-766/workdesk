-- +goose Up

-- Images pasted or uploaded into a Knowledge page. Bytes live in the
-- content-addressed `files` store; this row ties them to the page, so a
-- shared page can serve its own images and nothing else.
CREATE TABLE page_assets (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    page_id      bigint NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    file_sha256  text NOT NULL REFERENCES files(sha256),
    mime_type    text NOT NULL,
    name         text NOT NULL DEFAULT '',
    size         bigint NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT page_assets_mime CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp'))
);
CREATE INDEX page_assets_page ON page_assets (page_id);

-- +goose Down
DROP TABLE page_assets;
