-- +goose Up

-- Networks the team may use workdesk from (Settings → IP restrictions).
-- They count only while app_settings.ip_access_on is true.
CREATE TABLE ip_networks (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    network    text NOT NULL UNIQUE, -- canonical CIDR, e.g. 203.0.113.7/32
    label      text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE ip_networks;
DELETE FROM app_settings WHERE key = 'ip_access_on';
