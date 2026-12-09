-- +goose Up

-- Business-hours calendars: when SLA clocks run.
CREATE TABLE business_calendars (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
    time_zone   text NOT NULL,
    all_day     boolean NOT NULL DEFAULT false,
    week        jsonb NOT NULL DEFAULT '[]',   -- 7 × {"open","start","end"}, Sunday first
    holidays    jsonb NOT NULL DEFAULT '[]',   -- [{"date":"2026-12-25","name":"Christmas"}]
    is_default  boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX business_calendars_name_key ON business_calendars (lower(name));
CREATE UNIQUE INDEX business_calendars_one_default ON business_calendars (is_default) WHERE is_default;

INSERT INTO business_calendars (name, time_zone, all_day, week, is_default) VALUES
('Around the clock', 'Asia/Kolkata', true,
 '[{"open":false,"start":540,"end":1080},{"open":true,"start":540,"end":1080},{"open":true,"start":540,"end":1080},{"open":true,"start":540,"end":1080},{"open":true,"start":540,"end":1080},{"open":true,"start":540,"end":1080},{"open":false,"start":540,"end":1080}]',
 true);

-- SLA policies: the first active policy whose conditions match a ticket
-- applies; the default policy catches the rest. Targets are minutes per
-- priority (0 = no target); "business" false means clock time.
CREATE TABLE sla_policies (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    description        text NOT NULL DEFAULT '',
    position           int NOT NULL DEFAULT 0,
    active             boolean NOT NULL DEFAULT true,
    is_default         boolean NOT NULL DEFAULT false,
    calendar_id        bigint NOT NULL REFERENCES business_calendars(id),
    project_ids        bigint[],   -- conditions; NULL = any
    group_ids          bigint[],
    type_ids           text[],
    targets            jsonb NOT NULL,
    pause_on_waiting   boolean NOT NULL DEFAULT true,
    remind_before      int NOT NULL DEFAULT 0,   -- minutes before a due time to remind the assignee; 0 = off
    escalations        jsonb NOT NULL DEFAULT '{"response":[],"resolution":[]}',
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sla_policies_name_key ON sla_policies (lower(name));
CREATE UNIQUE INDEX sla_policies_one_default ON sla_policies (is_default) WHERE is_default;

-- The default keeps today's response targets (urgent 1h, high 4h, normal 24h, low 72h).
INSERT INTO sla_policies (name, description, position, is_default, calendar_id, targets) VALUES
('Default SLA', 'Applies to every ticket no other policy covers.', 1000, true, (SELECT id FROM business_calendars WHERE is_default),
 '{"urgent":{"first":60,"next":60,"resolve":240,"business":true},
   "high":{"first":240,"next":240,"resolve":1440,"business":true},
   "normal":{"first":1440,"next":1440,"resolve":4320,"business":true},
   "low":{"first":4320,"next":4320,"resolve":10080,"business":true}}');

-- Groups that had their own response target become policies of their own.
INSERT INTO sla_policies (name, description, position, calendar_id, group_ids, targets)
SELECT left('Group: ' || g.name || ' (' || p.key || ')', 80), 'Moved from the group''s response target.', row_number() OVER (ORDER BY g.id),
       (SELECT id FROM business_calendars WHERE is_default), ARRAY[g.id],
       jsonb_build_object(
         'urgent', jsonb_build_object('first', g.sla_hours * 60, 'next', g.sla_hours * 60, 'resolve', 0, 'business', true),
         'high',   jsonb_build_object('first', g.sla_hours * 60, 'next', g.sla_hours * 60, 'resolve', 0, 'business', true),
         'normal', jsonb_build_object('first', g.sla_hours * 60, 'next', g.sla_hours * 60, 'resolve', 0, 'business', true),
         'low',    jsonb_build_object('first', g.sla_hours * 60, 'next', g.sla_hours * 60, 'resolve', 0, 'business', true))
FROM ticket_groups g JOIN ticket_projects p ON p.id = g.project_id WHERE g.sla_hours IS NOT NULL;
ALTER TABLE ticket_groups DROP COLUMN sla_hours;

-- Ticket timers. sla_due_at stays the current response due time (first or
-- next); resolution_due is new. *_started_at mark when each clock started,
-- *_paused_min how much working time it spent paused, sla_paused_at when the
-- current pause began. Breach flags feed reports; sla_alerts remembers which
-- reminders and escalations went out for the current due times.
ALTER TABLE tickets
    ADD COLUMN sla_policy_id        bigint REFERENCES sla_policies(id) ON DELETE SET NULL,
    ADD COLUMN resp_started_at      timestamptz,
    ADD COLUMN resp_paused_min      int NOT NULL DEFAULT 0,
    ADD COLUMN first_responded_at   timestamptz,
    ADD COLUMN res_started_at       timestamptz,
    ADD COLUMN res_paused_min       int NOT NULL DEFAULT 0,
    ADD COLUMN resolution_due       timestamptz,
    ADD COLUMN sla_paused_at        timestamptz,
    ADD COLUMN response_breached    boolean NOT NULL DEFAULT false,
    ADD COLUMN resolution_breached  boolean NOT NULL DEFAULT false,
    ADD COLUMN sla_alerts           jsonb NOT NULL DEFAULT '{}';

-- Existing tickets keep their response clock; resolution clocks start with
-- new tickets only (older ones would be overdue on day one).
UPDATE tickets SET resp_started_at = coalesce(last_inbound_at, created_at) WHERE sla_due_at IS NOT NULL;
UPDATE tickets SET first_responded_at = last_outbound_at WHERE last_outbound_at IS NOT NULL;
UPDATE tickets t SET sla_policy_id = coalesce(
    (SELECT s.id FROM sla_policies s WHERE t.group_id = ANY(s.group_ids) ORDER BY s.position LIMIT 1),
    (SELECT id FROM sla_policies WHERE is_default));
CREATE INDEX tickets_resolution_due_idx ON tickets (resolution_due) WHERE resolution_due IS NOT NULL;

-- +goose Down
DROP INDEX tickets_resolution_due_idx;
ALTER TABLE tickets DROP COLUMN sla_alerts, DROP COLUMN resolution_breached, DROP COLUMN response_breached,
    DROP COLUMN sla_paused_at, DROP COLUMN resolution_due, DROP COLUMN res_paused_min, DROP COLUMN res_started_at,
    DROP COLUMN first_responded_at, DROP COLUMN resp_paused_min, DROP COLUMN resp_started_at, DROP COLUMN sla_policy_id;
ALTER TABLE ticket_groups ADD COLUMN sla_hours int;
DROP TABLE sla_policies;
DROP TABLE business_calendars;
