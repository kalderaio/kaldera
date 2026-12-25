-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- The aviation service's collections. Each row keeps a whole document; the other columns copy the fields it is
-- found and ordered by.

CREATE TABLE IF NOT EXISTS aviation_notices (
    id         TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT '',
    number_key TEXT NOT NULL DEFAULT '',
    corrects   TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT aviation_notices_status CHECK (status IN ('draft', 'pending_approval', 'sent')),
    CONSTRAINT aviation_notices_sent_numbered CHECK (status <> 'sent' OR (number_key <> '' AND doc->>'text' IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS aviation_notices_volcano ON aviation_notices (volcano, sort_at DESC);
CREATE INDEX IF NOT EXISTS aviation_notices_sort ON aviation_notices (sort_at DESC);
-- A number is held by one notice of a volcano and indicator; one notice per volcano awaits approval; a notice is
-- corrected by at most one sent notice.
CREATE UNIQUE INDEX IF NOT EXISTS aviation_notices_number ON aviation_notices (number_key) WHERE number_key <> '';
CREATE UNIQUE INDEX IF NOT EXISTS aviation_notices_one_pending ON aviation_notices (volcano) WHERE status = 'pending_approval';
CREATE UNIQUE INDEX IF NOT EXISTS aviation_notices_one_correction ON aviation_notices (corrects) WHERE corrects <> '' AND status = 'sent';

-- A sent notice is what aviation received: no UPDATE or DELETE reaches it, whatever the client.
CREATE OR REPLACE FUNCTION aviation_notice_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status = 'sent' THEN
        RAISE EXCEPTION 'aviation notice % was sent and is immutable', OLD.id USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aviation_notices_frozen ON aviation_notices;
CREATE TRIGGER aviation_notices_frozen BEFORE UPDATE OR DELETE ON aviation_notices
    FOR EACH ROW EXECUTE FUNCTION aviation_notice_frozen();

-- Every step of every notice, kept even when a draft is deleted; rows are only ever added.
CREATE TABLE IF NOT EXISTS aviation_notice_history (
    id         TEXT PRIMARY KEY,
    notice_id  TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aviation_notice_history_notice ON aviation_notice_history (notice_id, sort_at DESC);

CREATE OR REPLACE FUNCTION aviation_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END $$;
DROP TRIGGER IF EXISTS aviation_notice_history_append_only ON aviation_notice_history;
CREATE TRIGGER aviation_notice_history_append_only BEFORE UPDATE OR DELETE ON aviation_notice_history
    FOR EACH ROW EXECUTE FUNCTION aviation_append_only();

CREATE TABLE IF NOT EXISTS aviation_deliveries (
    id         TEXT PRIMARY KEY,
    notice_id  TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aviation_deliveries_notice ON aviation_deliveries (notice_id);

CREATE TABLE IF NOT EXISTS aviation_observations (
    id         TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aviation_observations_volcano ON aviation_observations (volcano, sort_at DESC);

CREATE TABLE IF NOT EXISTS aviation_recipients (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS aviation_settings (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
