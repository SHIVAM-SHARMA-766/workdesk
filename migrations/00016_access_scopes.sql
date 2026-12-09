-- +goose Up

-- Narrow a person's access inside a module: which ticket projects (clients),
-- which boards, which knowledge spaces. A module listed in users.scoped is
-- limited to the rows in user_access; a module not listed means everything,
-- including projects, boards and spaces created later.
ALTER TABLE users ADD COLUMN scoped text[] NOT NULL DEFAULT '{}';

CREATE TABLE user_access (
    user_id  bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module   text NOT NULL CHECK (module IN ('tickets', 'boards', 'kb')),
    ref_id   bigint NOT NULL,
    PRIMARY KEY (user_id, module, ref_id)
);

-- +goose Down
DROP TABLE user_access;
ALTER TABLE users DROP COLUMN scoped;
