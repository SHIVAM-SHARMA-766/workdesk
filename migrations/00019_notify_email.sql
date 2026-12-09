-- +goose Up

-- Email copies of notifications. Each person decides (default on); admins
-- can also set it for the people they manage.
ALTER TABLE users ADD COLUMN notify_email boolean NOT NULL DEFAULT true;

-- Delivery state of the email copy: '' waiting, sent, skipped (turned off),
-- failed (gave up after retries).
ALTER TABLE notifications
    ADD COLUMN email_state    text NOT NULL DEFAULT '' CHECK (email_state IN ('', 'sent', 'skipped', 'failed')),
    ADD COLUMN email_attempts int NOT NULL DEFAULT 0,
    ADD COLUMN email_error    text NOT NULL DEFAULT '';
-- Notifications made before this existed are not emailed after the fact.
UPDATE notifications SET email_state = 'skipped';
CREATE INDEX notifications_email_due_idx ON notifications (id) WHERE email_state = '';

-- +goose Down
DROP INDEX notifications_email_due_idx;
ALTER TABLE notifications DROP COLUMN email_error, DROP COLUMN email_attempts, DROP COLUMN email_state;
ALTER TABLE users DROP COLUMN notify_email;
