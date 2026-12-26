-- The alarm service's collections. Each row keeps a whole document (an alarm with its timeline, a team with its
-- rotation and escalation ladder, a routing rule, a rota override, a handover note, a source's status); the other
-- columns copy the fields it is found and ordered by.
-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.

CREATE TABLE IF NOT EXISTS alarms_alarms (
    id         TEXT PRIMARY KEY,
    dedup_key  TEXT NOT NULL DEFAULT '',
    open       TEXT NOT NULL DEFAULT '',
    drill      TEXT NOT NULL DEFAULT '0',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alarms_alarms_key ON alarms_alarms (dedup_key, sort_at DESC);
CREATE INDEX IF NOT EXISTS alarms_alarms_open ON alarms_alarms (open, sort_at DESC);
CREATE INDEX IF NOT EXISTS alarms_alarms_drill ON alarms_alarms (sort_at DESC) WHERE drill = '1';
CREATE INDEX IF NOT EXISTS alarms_alarms_sort ON alarms_alarms (sort_at DESC);

CREATE TABLE IF NOT EXISTS alarms_teams (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS alarms_rules (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS alarms_overrides (
    id         TEXT PRIMARY KEY,
    team_id    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alarms_overrides_team ON alarms_overrides (team_id);

CREATE TABLE IF NOT EXISTS alarms_handovers (
    id         TEXT PRIMARY KEY,
    team_id    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alarms_handovers_team ON alarms_handovers (team_id);

CREATE TABLE IF NOT EXISTS alarms_state (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Each volcano's multi-parameter criteria, one versioned document per volcano. Each change is a new row; the latest
-- row of a scope is current, and a NULL doc removes the scope.
CREATE TABLE IF NOT EXISTS alarms_criteria (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

-- Each person's inbox. The alarms themselves are not copied: the inbox reads them from alarms_alarms. These tables add
-- the messages apps sent to one person, and what each person has read.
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
