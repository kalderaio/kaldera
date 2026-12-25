-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- Failure-forecast fits, the daily noise correlation functions (float16, compressed), the dv/v series per pair, and
-- requests to make a volcano's correlations again.

CREATE TABLE IF NOT EXISTS fits (
    id         TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL,
    label      TEXT NOT NULL,
    input      JSONB NOT NULL,
    params     JSONB NOT NULL,
    result     JSONB NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fits_volcano ON fits (volcano, created_at DESC);

CREATE TABLE IF NOT EXISTS ccfs (
    volcano     TEXT NOT NULL,
    pair        TEXT NOT NULL,
    signature   TEXT NOT NULL,
    day         DATE NOT NULL,
    windows     INTEGER NOT NULL,
    data        BYTEA NOT NULL,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (volcano, pair, signature, day)
);
CREATE INDEX IF NOT EXISTS ccfs_volcano_day ON ccfs (volcano, day);

CREATE TABLE IF NOT EXISTS dvv (
    volcano TEXT NOT NULL,
    pair    TEXT NOT NULL,
    day     DATE NOT NULL,
    dvv     DOUBLE PRECISION NOT NULL,
    cc      DOUBLE PRECISION NOT NULL,
    err     DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (volcano, pair, day)
);

CREATE TABLE IF NOT EXISTS recompute (
    volcano      TEXT PRIMARY KEY,
    from_day     DATE NOT NULL,
    requested_by TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL
);
