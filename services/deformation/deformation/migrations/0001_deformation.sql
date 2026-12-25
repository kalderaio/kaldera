-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- Network settings, daily GNSS solutions, tilt daily means, EDM measurements, event annotations, model runs and
-- the audit trail.

CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
INSERT INTO meta (key, value) VALUES ('version', '0') ON CONFLICT (key) DO NOTHING;

-- The geodetic network of each volcano, one versioned document per volcano id. Each change is a new row; the latest
-- row of a scope is current, and a NULL doc removes the volcano.
CREATE TABLE IF NOT EXISTS network_settings (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

-- One solution per station and UTC day, east/north/up in mm in the global frame relative to the station's reference
-- coordinates. A final solution replaces the rapid one; a rapid one never replaces a final one.
CREATE TABLE IF NOT EXISTS solutions (
    station        TEXT NOT NULL,
    day            DATE NOT NULL,
    product        TEXT NOT NULL CHECK (product IN ('rapid', 'final')),
    source         TEXT NOT NULL,
    e              DOUBLE PRECISION NOT NULL,
    n              DOUBLE PRECISION NOT NULL,
    u              DOUBLE PRECISION NOT NULL,
    se             DOUBLE PRECISION NOT NULL,
    sn             DOUBLE PRECISION NOT NULL,
    su             DOUBLE PRECISION NOT NULL,
    x              DOUBLE PRECISION,
    y              DOUBLE PRECISION,
    z              DOUBLE PRECISION,
    fix_rate       DOUBLE PRECISION NOT NULL,
    rms_mm         DOUBLE PRECISION NOT NULL,
    satellites     INTEGER NOT NULL,
    epochs         INTEGER NOT NULL,
    engine         TEXT NOT NULL,
    engine_version TEXT NOT NULL,
    products       JSONB NOT NULL,
    processed_at   TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (station, day)
);

-- The ECEF position every later day of a station is expressed against (its first solution, or configured).
CREATE TABLE IF NOT EXISTS station_reference (
    station TEXT PRIMARY KEY,
    x       DOUBLE PRECISION NOT NULL,
    y       DOUBLE PRECISION NOT NULL,
    z       DOUBLE PRECISION NOT NULL,
    set_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Attempts at a day that has no solution yet, or only a rapid one, so retries back off.
CREATE TABLE IF NOT EXISTS gnss_jobs (
    station     TEXT NOT NULL,
    day         DATE NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    last_error  TEXT NOT NULL DEFAULT '',
    next_try_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (station, day)
);

CREATE TABLE IF NOT EXISTS tilt_daily (
    station      TEXT NOT NULL,
    day          DATE NOT NULL,
    x            DOUBLE PRECISION NOT NULL,
    y            DOUBLE PRECISION NOT NULL,
    temperature  DOUBLE PRECISION,
    samples      INTEGER NOT NULL,
    source       TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (station, day)
);

CREATE TABLE IF NOT EXISTS events (
    id         TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    at         TIMESTAMPTZ NOT NULL,
    stations   TEXT[] NOT NULL DEFAULT '{}',
    title      TEXT NOT NULL,
    notes      TEXT NOT NULL DEFAULT '',
    step       BOOLEAN NOT NULL DEFAULT false,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    volcano    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_volcano ON events (volcano, at);

-- Measurements recorded here, ingested from the registry's manual readings (source registry) or simulated.
-- A deleted one keeps its row (deleted_at) so a reading ingested again stays deleted.
CREATE TABLE IF NOT EXISTS edm_measurements (
    id            TEXT PRIMARY KEY,
    line_id       TEXT NOT NULL,
    measured_at   TIMESTAMPTZ NOT NULL,
    distance_m    DOUBLE PRECISION NOT NULL,
    sigma_mm      DOUBLE PRECISION NOT NULL,
    temperature_c DOUBLE PRECISION,
    pressure_hpa  DOUBLE PRECISION,
    campaign      TEXT NOT NULL,
    notes         TEXT NOT NULL DEFAULT '',
    recorded_by   TEXT NOT NULL,
    source        TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS edm_measurements_line ON edm_measurements (line_id, measured_at);

CREATE TABLE IF NOT EXISTS models (
    id         TEXT PRIMARY KEY,
    run        JSONB NOT NULL,
    title      TEXT NOT NULL,
    notes      TEXT NOT NULL DEFAULT '',
    preferred  BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL,
    volcano    TEXT NOT NULL
);
-- One preferred run per volcano.
CREATE UNIQUE INDEX IF NOT EXISTS models_one_preferred ON models (volcano) WHERE preferred;

CREATE TABLE IF NOT EXISTS audit (
    id       BIGSERIAL PRIMARY KEY,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor    TEXT NOT NULL,
    via      TEXT NOT NULL DEFAULT '',
    action   TEXT NOT NULL,
    resource TEXT NOT NULL,
    detail   TEXT NOT NULL DEFAULT ''
);
