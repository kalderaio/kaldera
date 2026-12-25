-- The network document is one row, replaced whole on every change under an optimistic version check, so every replica
-- validates a change against the latest document and two writers can never both commit on top of the same version.
-- Changes are human-rate; the document holds the change log.
CREATE TABLE IF NOT EXISTS registry_document (
    id         SMALLINT PRIMARY KEY CHECK (id = 1),
    version    BIGINT NOT NULL,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Read-only copies of other regions' registries, followed from their change events. Rows change only when an event's
-- change-log sequence is newer than the stored one, so replays and duplicates do nothing.
CREATE TABLE IF NOT EXISTS registry_replica (
    region   TEXT NOT NULL,
    type     TEXT NOT NULL,
    id       TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    at       TIMESTAMPTZ NOT NULL,
    deleted  BOOLEAN NOT NULL DEFAULT false,
    object   JSONB,
    PRIMARY KEY (region, type, id)
);

CREATE TABLE IF NOT EXISTS registry_replica_regions (
    region       TEXT PRIMARY KEY,
    sequence     INTEGER NOT NULL,
    event_at     TIMESTAMPTZ,
    applied_at   TIMESTAMPTZ NOT NULL,
    kafka_offset BIGINT NOT NULL
);

-- The stream inventory, one versioned document per FDSN network (scope: its code) and, in a national region, per
-- federated region (scope: region:<id>). Each change is a new row; the latest row of a scope is current, and a NULL
-- doc removes the scope.
CREATE TABLE IF NOT EXISTS registry_inventory (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);
