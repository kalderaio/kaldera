-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.

CREATE TABLE IF NOT EXISTS locations (
    volcano      TEXT NOT NULL,
    time         TIMESTAMPTZ NOT NULL,
    window_s     INTEGER NOT NULL,
    lat          DOUBLE PRECISION NOT NULL,
    lon          DOUBLE PRECISION NOT NULL,
    e_m          DOUBLE PRECISION NOT NULL,
    n_m          DOUBLE PRECISION NOT NULL,
    elevation_m  DOUBLE PRECISION NOT NULL,
    a0           DOUBLE PRECISION NOT NULL,
    misfit       DOUBLE PRECISION NOT NULL,
    stations     INTEGER NOT NULL,
    semi_major_m DOUBLE PRECISION NOT NULL,
    semi_minor_m DOUBLE PRECISION NOT NULL,
    azimuth_deg  DOUBLE PRECISION NOT NULL,
    at_edge      BOOLEAN NOT NULL,
    signature    TEXT NOT NULL,
    amplitudes   JSONB NOT NULL,
    PRIMARY KEY (volcano, time)
);

CREATE TABLE IF NOT EXISTS dr (
    volcano     TEXT NOT NULL,
    station     TEXT NOT NULL,
    time        TIMESTAMPTZ NOT NULL,
    body_cm2    DOUBLE PRECISION NOT NULL,
    surface_cm2 DOUBLE PRECISION NOT NULL,
    distance_m  DOUBLE PRECISION NOT NULL,
    located     BOOLEAN NOT NULL,
    PRIMARY KEY (volcano, station, time)
);
CREATE INDEX IF NOT EXISTS dr_volcano_time ON dr (volcano, time);

CREATE TABLE IF NOT EXISTS calibrations (
    id          TEXT PRIMARY KEY,
    volcano     TEXT NOT NULL,
    events      JSONB NOT NULL,
    params      JSONB NOT NULL,
    status      TEXT NOT NULL,
    review      TEXT NOT NULL,
    created_by  TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    factors     JSONB NOT NULL,
    per_event   JSONB NOT NULL,
    previous    JSONB NOT NULL,
    error       TEXT NOT NULL DEFAULT '',
    finished_at TIMESTAMPTZ,
    reviewed_by TEXT NOT NULL DEFAULT '',
    reviewed_at TIMESTAMPTZ,
    note        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS calibrations_volcano ON calibrations (volcano, created_at);

CREATE TABLE IF NOT EXISTS audit (
    id       BIGSERIAL PRIMARY KEY,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor    TEXT NOT NULL,
    action   TEXT NOT NULL,
    resource TEXT NOT NULL,
    detail   TEXT NOT NULL DEFAULT ''
);
