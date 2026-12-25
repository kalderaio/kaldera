-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- The broadcast service's collections. Each row keeps a whole document (a contact, organisation, group,
-- template, channel, broadcast, recipient, reply, history entry, …); the other columns copy the fields it is found
-- and ordered by. Recipients are also the dispatcher's queue: due is when each next needs attention.

CREATE TABLE IF NOT EXISTS broadcast_contacts (
    id         TEXT PRIMARY KEY,
    org_id     TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS broadcast_contacts_org ON broadcast_contacts (org_id) WHERE org_id <> '';

CREATE TABLE IF NOT EXISTS broadcast_organisations (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_groups (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_suppressions (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_dismissed (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_history (
    id         TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS broadcast_history_contact ON broadcast_history (contact_id, sort_at DESC);

CREATE TABLE IF NOT EXISTS broadcast_templates (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_channels (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_settings (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_broadcasts (
    id         TEXT PRIMARY KEY,
    phase      TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_recipients (
    id           TEXT PRIMARY KEY,
    broadcast_id TEXT NOT NULL DEFAULT '',
    contact_id   TEXT NOT NULL DEFAULT '',
    state        TEXT NOT NULL DEFAULT '',
    due          TEXT NOT NULL DEFAULT '',
    ref          TEXT NOT NULL DEFAULT '',
    addr         TEXT NOT NULL DEFAULT '',
    sort_at      TEXT NOT NULL DEFAULT '',
    doc          JSONB NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS broadcast_recipients_broadcast ON broadcast_recipients (broadcast_id);
CREATE INDEX IF NOT EXISTS broadcast_recipients_contact ON broadcast_recipients (contact_id);
CREATE INDEX IF NOT EXISTS broadcast_recipients_due ON broadcast_recipients (due) WHERE due <> '';
CREATE INDEX IF NOT EXISTS broadcast_recipients_ref ON broadcast_recipients (ref) WHERE ref <> '';
CREATE INDEX IF NOT EXISTS broadcast_recipients_addr ON broadcast_recipients (addr, sort_at DESC);

CREATE TABLE IF NOT EXISTS broadcast_replies (
    id           TEXT PRIMARY KEY,
    broadcast_id TEXT NOT NULL DEFAULT '',
    contact_id   TEXT NOT NULL DEFAULT '',
    sort_at      TEXT NOT NULL DEFAULT '',
    doc          JSONB NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS broadcast_replies_at ON broadcast_replies (sort_at DESC);
CREATE INDEX IF NOT EXISTS broadcast_replies_contact ON broadcast_replies (contact_id);

CREATE TABLE IF NOT EXISTS broadcast_daily (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
