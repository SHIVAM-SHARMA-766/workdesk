-- +goose Up

-- Excalidraw drawings. A drawing has one or more pages (scenes).
CREATE TABLE drawings (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title         text NOT NULL,
    mode          text NOT NULL DEFAULT 'sketch' CHECK (mode IN ('sketch','clean')),
    thumb_sha256  text REFERENCES files(sha256),  -- PNG preview of the first page
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    search        tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(title, ''))) STORED,
    CONSTRAINT drawings_title_len CHECK (char_length(title) BETWEEN 1 AND 200)
);
CREATE INDEX drawings_updated_idx ON drawings (updated_at DESC);
CREATE INDEX drawings_search_idx ON drawings USING gin (search);

CREATE TABLE drawing_pages (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    drawing_id  bigint NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
    name        text NOT NULL DEFAULT 'Page 1',
    position    int NOT NULL DEFAULT 0,
    scene       jsonb NOT NULL DEFAULT '{"elements":[],"appState":{}}',
    text        text NOT NULL DEFAULT '',          -- text of all elements, for search
    version     int NOT NULL DEFAULT 1,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT drawing_pages_name_len CHECK (char_length(name) BETWEEN 1 AND 60),
    CONSTRAINT drawing_pages_scene_size CHECK (octet_length(scene::text) <= 10000000)
);
CREATE INDEX drawing_pages_drawing_idx ON drawing_pages (drawing_id, position);

CREATE TABLE drawing_versions (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    page_id     bigint NOT NULL REFERENCES drawing_pages(id) ON DELETE CASCADE,
    version     int NOT NULL,
    scene       jsonb NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX drawing_versions_page_idx ON drawing_versions (page_id, version DESC);

-- Images placed on a canvas. Excalidraw refers to them by its own file id.
CREATE TABLE drawing_files (
    drawing_id   bigint NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
    file_id      text NOT NULL,
    file_sha256  text NOT NULL REFERENCES files(sha256),
    mime_type    text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (drawing_id, file_id),
    CONSTRAINT drawing_files_id_format CHECK (file_id ~ '^[A-Za-z0-9_-]{1,100}$')
);

-- +goose Down
DROP TABLE drawing_files;
DROP TABLE drawing_versions;
DROP TABLE drawing_pages;
DROP TABLE drawings;
