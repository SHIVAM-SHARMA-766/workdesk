-- +goose Up

CREATE TABLE mailboxes (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email          text NOT NULL,
    display_name   text NOT NULL DEFAULT '',
    color          text NOT NULL DEFAULT '#6366f1',
    imap_host      text NOT NULL DEFAULT 'imap.gmail.com',
    imap_port      int  NOT NULL DEFAULT 993,
    smtp_host      text NOT NULL DEFAULT 'smtp.gmail.com',
    smtp_port      int  NOT NULL DEFAULT 587,
    username       text NOT NULL,
    password_enc   bytea NOT NULL,          -- AES-GCM sealed app password
    signature      text NOT NULL DEFAULT '',
    enabled        boolean NOT NULL DEFAULT true,
    ai_enabled     boolean NOT NULL DEFAULT false,
    gemini_key_enc bytea,                   -- this Google account's own key (phase 6)
    import_days    int NOT NULL DEFAULT 14, -- history pulled on first sync
    uidvalidity    bigint NOT NULL DEFAULT 0,
    last_uid       bigint NOT NULL DEFAULT 0,
    last_sync_at   timestamptz,
    last_error     text NOT NULL DEFAULT '',
    created_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT mailboxes_color_hex CHECK (color ~ '^#[0-9a-fA-F]{6}$')
);
CREATE UNIQUE INDEX mailboxes_email_key ON mailboxes (lower(email));

CREATE TABLE tickets (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mailbox_id       bigint NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    subject          text NOT NULL DEFAULT '',
    requester_email  text NOT NULL DEFAULT '',
    requester_name   text NOT NULL DEFAULT '',
    status           text NOT NULL DEFAULT 'new'
                     CHECK (status IN ('new','open','pending','snoozed','resolved','closed','spam')),
    priority         text NOT NULL DEFAULT 'normal'
                     CHECK (priority IN ('low','normal','high','urgent')),
    snoozed_until    timestamptz,
    sla_due_at       timestamptz,
    unread           boolean NOT NULL DEFAULT true,
    automated        boolean NOT NULL DEFAULT false, -- opened by a newsletter/bounce/auto-reply
    message_count    int NOT NULL DEFAULT 0,
    last_message_at  timestamptz NOT NULL DEFAULT now(),
    last_inbound_at  timestamptz,
    last_outbound_at timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    search           tsvector GENERATED ALWAYS AS (
                       setweight(to_tsvector('simple', coalesce(subject, '')), 'A') ||
                       setweight(to_tsvector('simple', coalesce(requester_name, '') || ' ' || coalesce(requester_email, '')), 'B')
                     ) STORED
);
CREATE INDEX tickets_list_idx ON tickets (status, automated, last_message_at DESC);
CREATE INDEX tickets_mailbox_idx ON tickets (mailbox_id, last_message_at DESC);
CREATE INDEX tickets_requester_idx ON tickets (lower(requester_email));
CREATE INDEX tickets_search_idx ON tickets USING gin (search);
CREATE INDEX tickets_snooze_idx ON tickets (snoozed_until) WHERE status = 'snoozed';

CREATE TABLE messages (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id       bigint NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    mailbox_id      bigint NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    direction       text NOT NULL CHECK (direction IN ('in','out','note')),
    message_id      text,                   -- RFC 5322 Message-ID without <>; NULL for notes
    in_reply_to     text NOT NULL DEFAULT '',
    refs            text[] NOT NULL DEFAULT '{}',
    from_email      text NOT NULL DEFAULT '',
    from_name       text NOT NULL DEFAULT '',
    to_addrs        jsonb NOT NULL DEFAULT '[]',
    cc_addrs        jsonb NOT NULL DEFAULT '[]',
    subject         text NOT NULL DEFAULT '',
    text_body       text NOT NULL DEFAULT '',
    html_body       text NOT NULL DEFAULT '', -- sanitised
    has_remote_images boolean NOT NULL DEFAULT false,
    auto_submitted  boolean NOT NULL DEFAULT false,
    imap_uid        bigint,
    sent_at         timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now(),
    search          tsvector GENERATED ALWAYS AS (
                      to_tsvector('simple', left(coalesce(subject, '') || ' ' || coalesce(text_body, ''), 200000))
                    ) STORED
);
CREATE UNIQUE INDEX messages_mailbox_msgid_key ON messages (mailbox_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX messages_ticket_idx ON messages (ticket_id, sent_at);
CREATE INDEX messages_search_idx ON messages USING gin (search);

CREATE TABLE files (
    sha256        text PRIMARY KEY,         -- content address; bytes live on disk
    size          bigint NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE attachments (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    message_id    bigint NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    file_sha256   text NOT NULL REFERENCES files(sha256),
    filename      text NOT NULL DEFAULT '',
    content_type  text NOT NULL DEFAULT 'application/octet-stream',
    content_id    text NOT NULL DEFAULT '', -- for inline cid: images
    inline        boolean NOT NULL DEFAULT false,
    size          bigint NOT NULL
);
CREATE INDEX attachments_message_idx ON attachments (message_id);

-- +goose Down
DROP TABLE attachments;
DROP TABLE files;
DROP TABLE messages;
DROP TABLE tickets;
DROP TABLE mailboxes;
