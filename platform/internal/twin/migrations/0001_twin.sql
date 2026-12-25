-- The twin's derived state. Nothing here is a source of truth: it can be rebuilt by polling the services again,
-- except the history of conditions (which the services do not keep), scenarios, decisions on predictions and
-- forward-model runs.
-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.

-- The last recorded state of each node, to diff the next poll against.
CREATE TABLE IF NOT EXISTS twin_current (
    node_id TEXT PRIMARY KEY,
    state   JSONB NOT NULL
);

-- A node's whole state from a time on; the state at any time is the day's snapshot with the later changes applied.
CREATE TABLE IF NOT EXISTS twin_state_changes (
    id      BIGSERIAL PRIMARY KEY,
    at      TIMESTAMPTZ NOT NULL,
    node_id TEXT NOT NULL DEFAULT '',
    state   JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS twin_state_changes_at ON twin_state_changes (at);

-- A snapshot of every node, once a day.
CREATE TABLE IF NOT EXISTS twin_snapshots (
    day     DATE NOT NULL,
    node_id TEXT NOT NULL,
    at      TIMESTAMPTZ NOT NULL,
    state   JSONB NOT NULL,
    PRIMARY KEY (day, node_id)
);
CREATE INDEX IF NOT EXISTS twin_snapshots_at ON twin_snapshots (at);

-- The worst condition of each node in each hour, for the timeline.
CREATE TABLE IF NOT EXISTS twin_hours (
    hour    TIMESTAMPTZ NOT NULL,
    node_id TEXT NOT NULL,
    cond    TEXT NOT NULL DEFAULT 'u',
    PRIMARY KEY (hour, node_id)
);

-- The merged change log: the twin's condition transitions and the sources' records, by their own ids.
CREATE TABLE IF NOT EXISTS twin_changes (
    id  TEXT PRIMARY KEY,
    at  TIMESTAMPTZ NOT NULL,
    doc JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS twin_changes_at ON twin_changes (at);

-- Hourly maxima of measures no source keeps a history of (link packet loss, storage).
CREATE TABLE IF NOT EXISTS twin_samples (
    node_id TEXT NOT NULL,
    metric  TEXT NOT NULL,
    hour    TIMESTAMPTZ NOT NULL,
    v       DOUBLE PRECISION NOT NULL DEFAULT 0,
    PRIMARY KEY (metric, node_id, hour)
);

CREATE TABLE IF NOT EXISTS twin_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS twin_forecasts (
    id  TEXT PRIMARY KEY,
    doc JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS twin_predictions (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS twin_scenarios (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Forward-model runs: a deformation source, the window it was compared over, and what it gave.
CREATE TABLE IF NOT EXISTS twin_forward_runs (
    id         TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS twin_forward_runs_volcano ON twin_forward_runs (volcano);
