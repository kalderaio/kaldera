-- migrate:allow blocking-index
-- Built in one transaction: the table is small, and an interrupted concurrent build would leave a broken index behind.
CREATE UNIQUE INDEX IF NOT EXISTS audit_events_entry ON audit_events (entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS audit_events_service ON audit_events (service, id DESC);
