-- Each person's inbox. The alarms themselves are not copied: the inbox reads them from alarms_alarms. These tables add
-- the messages apps sent to one person, and what each person has read.
-- migrate:allow blocking-index
-- The index is created with its table, which is empty, so nothing waits on it.

CREATE TABLE IF NOT EXISTS alarms_inbox_messages (
    id         TEXT PRIMARY KEY,
    owner      TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alarms_inbox_messages_owner ON alarms_inbox_messages (owner, sort_at DESC);

CREATE TABLE IF NOT EXISTS alarms_inbox_state (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
