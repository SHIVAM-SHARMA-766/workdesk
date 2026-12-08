-- +goose Up

CREATE TABLE spaces (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    key         text NOT NULL,          -- slug-ish: 'eng', 'journal', 'inbox'
    name        text NOT NULL,
    color       text NOT NULL DEFAULT '#6366f1',
    kind        text NOT NULL DEFAULT 'normal' CHECK (kind IN ('normal','journal','inbox')),
    position    int NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT spaces_key_format CHECK (key ~ '^[a-z][a-z0-9-]{1,29}$'),
    CONSTRAINT spaces_name_len CHECK (char_length(name) BETWEEN 1 AND 60),
    CONSTRAINT spaces_color_hex CHECK (color ~ '^#[0-9a-fA-F]{6}$')
);
CREATE UNIQUE INDEX spaces_key_key ON spaces (key);
-- One journal and one clipper inbox at most.
CREATE UNIQUE INDEX spaces_one_journal ON spaces (kind) WHERE kind IN ('journal','inbox');

CREATE TABLE pages (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    space_id     bigint NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    parent_id    bigint REFERENCES pages(id) ON DELETE CASCADE,
    title        text NOT NULL,
    body         text NOT NULL DEFAULT '',      -- Markdown
    position     double precision NOT NULL DEFAULT 0,
    daily_date   date,                           -- journal pages only
    source_url   text NOT NULL DEFAULT '',       -- web clips
    version      int NOT NULL DEFAULT 1,         -- optimistic concurrency + history
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    search       tsvector GENERATED ALWAYS AS (
                   setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
                   setweight(to_tsvector('simple', left(coalesce(body, ''), 200000)), 'B')
                 ) STORED,
    CONSTRAINT pages_title_len CHECK (char_length(title) BETWEEN 1 AND 200),
    CONSTRAINT pages_body_len CHECK (octet_length(body) <= 2000000)
);
CREATE INDEX pages_tree_idx ON pages (space_id, parent_id, position);
CREATE INDEX pages_title_idx ON pages (lower(title));
CREATE UNIQUE INDEX pages_daily_key ON pages (daily_date) WHERE daily_date IS NOT NULL;
CREATE INDEX pages_search_idx ON pages USING gin (search);
CREATE INDEX pages_updated_idx ON pages (updated_at DESC);

-- Snapshot of every saved version (edits within a few minutes coalesce).
CREATE TABLE page_versions (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    page_id     bigint NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    version     int NOT NULL,
    title       text NOT NULL,
    body        text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (page_id, version)
);

-- [[wiki links]] parsed from bodies on save. dst_page_id is NULL for links to
-- pages that do not exist yet (shown as "create this page").
CREATE TABLE page_links (
    src_page_id  bigint NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    dst_title    text NOT NULL,
    dst_page_id  bigint REFERENCES pages(id) ON DELETE SET NULL,
    PRIMARY KEY (src_page_id, dst_title)
);
CREATE INDEX page_links_dst_idx ON page_links (dst_page_id);
CREATE INDEX page_links_title_idx ON page_links (lower(dst_title));

-- Read-only public links. Only the SHA-256 of the token is stored.
CREATE TABLE share_links (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    page_id     bigint NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    token_hash  bytea NOT NULL UNIQUE,
    expires_at  timestamptz NOT NULL,
    revoked_at  timestamptz,
    views       int NOT NULL DEFAULT 0,
    last_viewed_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX share_links_page_idx ON share_links (page_id);

-- +goose Down
DROP TABLE share_links;
DROP TABLE page_links;
DROP TABLE page_versions;
DROP TABLE pages;
DROP TABLE spaces;
