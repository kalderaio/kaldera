-- Signed agent builds and program bundles, and their rollouts.
-- migrate:allow blocking-index
-- The index is created with its table, which is empty, so building it blocks nothing.

-- Agent builds are per flavor, so one flavor's version never replaces another's.
CREATE TABLE IF NOT EXISTS fleet_releases (
    version     TEXT NOT NULL,
    platform    TEXT NOT NULL,
    sha256      TEXT NOT NULL,
    size        BIGINT NOT NULL,
    signature   TEXT NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL,
    uploaded_by TEXT NOT NULL,
    flavor      TEXT NOT NULL DEFAULT 'standard',
    PRIMARY KEY (flavor, version, platform)
);

CREATE TABLE IF NOT EXISTS fleet_program_releases (
    name        TEXT NOT NULL,
    version     TEXT NOT NULL,
    platform    TEXT NOT NULL,
    sha256      TEXT NOT NULL,
    size        BIGINT NOT NULL,
    signature   TEXT NOT NULL,
    command     JSONB NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL,
    uploaded_by TEXT NOT NULL,
    PRIMARY KEY (name, version, platform)
);

-- A rollout (agent or program) is one document; the partial unique index keeps a single rollout running or paused
-- across replicas.
CREATE TABLE IF NOT EXISTS fleet_rollouts (
    id         TEXT PRIMARY KEY,
    version    TEXT NOT NULL,
    state      TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    doc        JSONB NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS fleet_rollouts_one_active ON fleet_rollouts ((true)) WHERE state IN ('running', 'paused');
