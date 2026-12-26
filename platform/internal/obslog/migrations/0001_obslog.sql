-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- The obslog service's collections. Each row keeps a whole document; the other columns copy the fields it is
-- found and ordered by.

CREATE OR REPLACE FUNCTION obslog_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END $$;

CREATE TABLE IF NOT EXISTS obslog_posts (
    id         TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS obslog_posts_volcano ON obslog_posts (volcano);

CREATE TABLE IF NOT EXISTS obslog_shifts (
    id         TEXT PRIMARY KEY,
    post_id    TEXT NOT NULL DEFAULT '',
    volcano    TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT obslog_shifts_status CHECK (status IN ('open', 'signed'))
);
CREATE INDEX IF NOT EXISTS obslog_shifts_post ON obslog_shifts (post_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS obslog_shifts_volcano ON obslog_shifts (volcano, sort_at DESC);

CREATE TABLE IF NOT EXISTS obslog_entries (
    id         TEXT PRIMARY KEY,
    post_id    TEXT NOT NULL DEFAULT '',
    shift_id   TEXT NOT NULL DEFAULT '',
    volcano    TEXT NOT NULL DEFAULT '',
    signed     TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS obslog_entries_volcano ON obslog_entries (volcano, sort_at DESC);
CREATE INDEX IF NOT EXISTS obslog_entries_shift ON obslog_entries (shift_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS obslog_entries_post ON obslog_entries (post_id, sort_at DESC);

-- A signed shift and its entries are the record of that watch: no UPDATE or DELETE reaches them, whatever the client.
CREATE OR REPLACE FUNCTION obslog_shift_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status = 'signed' THEN
        RAISE EXCEPTION 'shift % was signed and is immutable', OLD.id USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS obslog_shifts_frozen ON obslog_shifts;
CREATE TRIGGER obslog_shifts_frozen BEFORE UPDATE OR DELETE ON obslog_shifts
    FOR EACH ROW EXECUTE FUNCTION obslog_shift_frozen();

CREATE OR REPLACE FUNCTION obslog_entry_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.signed = 'true' THEN
        RAISE EXCEPTION 'entry % belongs to a signed shift and is immutable', OLD.id USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS obslog_entries_frozen ON obslog_entries;
CREATE TRIGGER obslog_entries_frozen BEFORE UPDATE OR DELETE ON obslog_entries
    FOR EACH ROW EXECUTE FUNCTION obslog_entry_frozen();

CREATE TABLE IF NOT EXISTS obslog_reports (
    id         TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL DEFAULT '',
    kind       TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT '',
    period_key TEXT NOT NULL DEFAULT '',
    corrects   TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT obslog_reports_status CHECK (status IN ('draft', 'submitted', 'signed')),
    CONSTRAINT obslog_reports_kind CHECK (kind IN ('six_hourly', 'daily', 'weekly', 'monthly')),
    CONSTRAINT obslog_reports_signed CHECK (status <> 'signed' OR (doc->>'signed_by' <> '' AND doc->>'signed_by' <> doc->>'created_by'))
);
CREATE INDEX IF NOT EXISTS obslog_reports_volcano ON obslog_reports (volcano, sort_at DESC);
CREATE INDEX IF NOT EXISTS obslog_reports_sort ON obslog_reports (sort_at DESC);
-- One first version per volcano, kind and period; a report is corrected by at most one newer version.
CREATE UNIQUE INDEX IF NOT EXISTS obslog_reports_period ON obslog_reports (period_key) WHERE period_key <> '';
CREATE UNIQUE INDEX IF NOT EXISTS obslog_reports_one_correction ON obslog_reports (corrects) WHERE corrects <> '';

CREATE OR REPLACE FUNCTION obslog_report_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status = 'signed' THEN
        RAISE EXCEPTION 'report % was signed and is immutable', OLD.id USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS obslog_reports_frozen ON obslog_reports;
CREATE TRIGGER obslog_reports_frozen BEFORE UPDATE OR DELETE ON obslog_reports
    FOR EACH ROW EXECUTE FUNCTION obslog_report_frozen();

-- Every step of every report, kept even when a draft is deleted; rows are only ever added.
CREATE TABLE IF NOT EXISTS obslog_report_history (
    id         TEXT PRIMARY KEY,
    report_id  TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS obslog_report_history_report ON obslog_report_history (report_id, sort_at DESC);
DROP TRIGGER IF EXISTS obslog_report_history_append_only ON obslog_report_history;
CREATE TRIGGER obslog_report_history_append_only BEFORE UPDATE OR DELETE ON obslog_report_history
    FOR EACH ROW EXECUTE FUNCTION obslog_append_only();

CREATE TABLE IF NOT EXISTS obslog_report_templates (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Pictures are named by their content, so a signed report's pictures can never change under it.
CREATE TABLE IF NOT EXISTS obslog_report_pictures (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS obslog_report_pictures_append_only ON obslog_report_pictures;
CREATE TRIGGER obslog_report_pictures_append_only BEFORE UPDATE OR DELETE ON obslog_report_pictures
    FOR EACH ROW EXECUTE FUNCTION obslog_append_only();

-- Compositions of series on one time axis, and the templates that start them. They hold no measurements.
CREATE TABLE IF NOT EXISTS obslog_boards (
    id         TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL DEFAULT '',
    kind       TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT obslog_boards_kind CHECK (kind IN ('board', 'template'))
);
CREATE INDEX IF NOT EXISTS obslog_boards_sort ON obslog_boards (sort_at DESC);

CREATE TABLE IF NOT EXISTS obslog_publications (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS obslog_settings (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
