-- +goose Up

-- Rules run on every inbound message, in position order. All conditions must
-- match (AND). conditions: [{"field":"from","op":"ends_with","value":"@linkedin.com"}]
-- actions: [{"type":"add_tag","value":"3"}, {"type":"set_priority","value":"high"}]
CREATE TABLE automation_rules (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text NOT NULL,
    enabled     boolean NOT NULL DEFAULT true,
    position    int NOT NULL DEFAULT 0,
    mailbox_id  bigint REFERENCES mailboxes(id) ON DELETE CASCADE, -- NULL = all mailboxes
    conditions  jsonb NOT NULL DEFAULT '[]',
    actions     jsonb NOT NULL DEFAULT '[]',
    stop        boolean NOT NULL DEFAULT false,  -- skip later rules when this one matches
    hits        bigint NOT NULL DEFAULT 0,
    last_hit_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT automation_rules_name_len CHECK (char_length(name) BETWEEN 1 AND 100)
);

-- Saved inbox filters shown under the folders.
CREATE TABLE saved_views (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text NOT NULL,
    params      jsonb NOT NULL DEFAULT '{}',   -- {"view":"all","mailbox":"2","q":"invoice","tag":"5"}
    position    int NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT saved_views_name_len CHECK (char_length(name) BETWEEN 1 AND 60)
);

-- Files uploaded for an outgoing reply, before the reply exists.
CREATE TABLE uploads (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    file_sha256   text NOT NULL REFERENCES files(sha256),
    filename      text NOT NULL,
    content_type  text NOT NULL,
    size          bigint NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tickets_sla_idx ON tickets (sla_due_at) WHERE sla_due_at IS NOT NULL;

-- +goose Down
DROP INDEX tickets_sla_idx;
DROP TABLE uploads;
DROP TABLE saved_views;
DROP TABLE automation_rules;
