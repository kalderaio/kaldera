-- The health rules, one versioned document per scope (the one scope is "platform"). Each change is a new row; the
-- latest row of a scope is current, and a NULL doc removes the scope.
CREATE TABLE IF NOT EXISTS health_settings (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

-- The latest heartbeat of every worker instance that health has no address for: the build it runs.
CREATE TABLE IF NOT EXISTS health_heartbeats (
    service    TEXT NOT NULL,
    instance   TEXT NOT NULL,
    release    TEXT NOT NULL,
    commit     TEXT NOT NULL,
    inputs     TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    heard_at   TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (service, instance)
);
