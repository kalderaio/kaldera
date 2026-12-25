-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- Each volcano's arrays, one versioned document per volcano id; the latest row of a scope is current and a NULL doc
-- removes the volcano.

CREATE TABLE IF NOT EXISTS array_settings (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

CREATE TABLE IF NOT EXISTS windows (
    array_id     TEXT NOT NULL,
    t            TIMESTAMPTZ NOT NULL,
    baz_deg      REAL,
    velocity_m_s REAL,
    correlation  REAL,
    residual_s   REAL,
    rms_pa       REAL NOT NULL,
    peak_pa      REAL NOT NULL,
    PRIMARY KEY (array_id, t)
);

CREATE TABLE IF NOT EXISTS detections (
    id           TEXT PRIMARY KEY,
    volcano      TEXT NOT NULL,
    array_id     TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('explosion', 'degassing')),
    onset        TIMESTAMPTZ NOT NULL,
    origin       TIMESTAMPTZ NOT NULL,
    duration_s   REAL NOT NULL,
    baz_deg      REAL NOT NULL,
    baz_dev_deg  REAL NOT NULL,
    velocity_m_s REAL NOT NULL,
    correlation  REAL NOT NULL,
    peak_pa      DOUBLE PRECISION NOT NULL,
    reduced_pa   DOUBLE PRECISION NOT NULL,
    distance_km  REAL NOT NULL,
    asr          DOUBLE PRECISION,
    seismic_um_s DOUBLE PRECISION,
    event_id     TEXT,
    catalogue    TEXT NOT NULL DEFAULT '',
    simulated    BOOLEAN NOT NULL DEFAULT false,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS detections_volcano_onset ON detections (volcano, onset DESC);
CREATE INDEX IF NOT EXISTS detections_array_onset ON detections (array_id, onset DESC);

CREATE TABLE IF NOT EXISTS cursors (
    key          TEXT PRIMARY KEY,
    processed_to TIMESTAMPTZ NOT NULL,
    extra        JSONB NOT NULL DEFAULT '{}',
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cameras (
    sid        TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL,
    settings   JSONB NOT NULL,
    version    INTEGER NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS profiles (
    sid       TEXT NOT NULL,
    t         TIMESTAMPTZ NOT NULL,
    x_m       JSONB NOT NULL,
    h_m       JSONB NOT NULL,
    height_m  REAL NOT NULL,
    area_m2   DOUBLE PRECISION NOT NULL,
    volume_m3 DOUBLE PRECISION NOT NULL,
    quality   REAL NOT NULL,
    sha256    TEXT NOT NULL,
    PRIMARY KEY (sid, t)
);

CREATE TABLE IF NOT EXISTS camera_detections (
    id         TEXT PRIMARY KEY,
    sid        TEXT NOT NULL,
    volcano    TEXT NOT NULL,
    t          TIMESTAMPTZ NOT NULL,
    roi_id     TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('rockfall', 'incandescence')),
    value      DOUBLE PRECISION NOT NULL,
    event_id   TEXT,
    event_type TEXT
);
CREATE INDEX IF NOT EXISTS camera_detections_sid_t ON camera_detections (sid, t);
