-- The audit trail holds every service's changes, not only IAM's own.
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS service TEXT NOT NULL DEFAULT 'iam';
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS entry_id TEXT;

CREATE OR REPLACE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'the audit trail is append-only' USING ERRCODE = '55000';
END $$;
DROP TRIGGER IF EXISTS audit_events_append_only ON audit_events;
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
    FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();
