-- +goose Up
-- Full data exports: one zip per request, made in the background, kept for
-- a week, downloadable by the owner only.
CREATE TABLE data_exports (
    id               bigserial PRIMARY KEY,
    requested_by     bigint REFERENCES users(id) ON DELETE SET NULL,
    status           text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed', 'expired')),
    include_files    boolean NOT NULL,
    stage            text NOT NULL DEFAULT '',
    step             integer NOT NULL DEFAULT 0,
    steps            integer NOT NULL DEFAULT 0,
    rows             bigint NOT NULL DEFAULT 0,
    files            integer NOT NULL DEFAULT 0,
    missing_files    integer NOT NULL DEFAULT 0,
    size             bigint NOT NULL DEFAULT 0,
    file_name        text NOT NULL DEFAULT '',
    error            text NOT NULL DEFAULT '',
    created_at       timestamptz NOT NULL DEFAULT now(),
    finished_at      timestamptz,
    expires_at       timestamptz,
    downloads        integer NOT NULL DEFAULT 0,
    last_download_at timestamptz
);
-- One export at a time.
CREATE UNIQUE INDEX data_exports_one_running ON data_exports ((true)) WHERE status = 'running';

-- +goose Down
DROP TABLE data_exports;
