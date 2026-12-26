-- migrate:allow blocking-index
-- The index is created with its table, which is empty.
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
