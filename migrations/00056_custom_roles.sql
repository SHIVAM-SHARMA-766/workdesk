-- +goose Up
-- Roles an admin makes: a base (agent, or viewer for read-only people) plus
-- what it may do (see auth/roles.go). users.role stays the base, so every
-- query that looks at it keeps working; role_id only refines it.
CREATE TABLE custom_roles (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  base        text NOT NULL CHECK (base IN ('agent', 'viewer')),
  permissions text[] NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX custom_roles_name_idx ON custom_roles (lower(name));

-- No cascade: a role in use cannot be deleted, or its people would quietly
-- get back everything the role took away.
ALTER TABLE users ADD COLUMN role_id bigint REFERENCES custom_roles(id),
  ADD CONSTRAINT users_role_id_base CHECK (role_id IS NULL OR role IN ('agent', 'viewer'));
CREATE INDEX users_role_id_idx ON users (role_id) WHERE role_id IS NOT NULL;

-- +goose Down
ALTER TABLE users DROP CONSTRAINT users_role_id_base, DROP COLUMN role_id;
DROP TABLE custom_roles;
