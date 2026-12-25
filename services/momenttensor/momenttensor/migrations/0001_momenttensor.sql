-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.

CREATE TABLE IF NOT EXISTS runs (
    id               TEXT PRIMARY KEY,
    event_id         TEXT NOT NULL,
    catalogue        TEXT NOT NULL,
    volcano          TEXT NOT NULL,
    created_by       TEXT NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    options          JSONB NOT NULL DEFAULT '{}',
    automatic        BOOLEAN NOT NULL DEFAULT false,
    origin_id        TEXT NOT NULL DEFAULT '',
    status           TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
    error            TEXT NOT NULL DEFAULT '',
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at       TIMESTAMPTZ,
    finished_at      TIMESTAMPTZ,
    moment_tensor_id TEXT NOT NULL DEFAULT '',
    result           JSONB,
    benchmark        JSONB
);
CREATE INDEX IF NOT EXISTS runs_event ON runs (event_id, created_at);
CREATE INDEX IF NOT EXISTS runs_status ON runs (status, created_at);

-- Observed and synthetic displacement per station and component, decimated for display.
CREATE TABLE IF NOT EXISTS fits (
    run_id             TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    sid                TEXT NOT NULL,
    component          TEXT NOT NULL CHECK (component IN ('Z', 'R', 'T')),
    start              TIMESTAMPTZ NOT NULL,
    sample_rate        DOUBLE PRECISION NOT NULL,
    observed           JSONB NOT NULL,
    synthetic          JSONB NOT NULL,
    variance_reduction DOUBLE PRECISION,
    time_shift_s       DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (run_id, sid, component)
);
