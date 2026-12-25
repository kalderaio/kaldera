-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.

CREATE TABLE IF NOT EXISTS settings (
    seq        BIGSERIAL PRIMARY KEY,
    kind       TEXT NOT NULL,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (kind, scope, version)
);

CREATE TABLE IF NOT EXISTS frames (
    sid          TEXT NOT NULL,
    sha256       TEXT NOT NULL,
    at           TIMESTAMPTZ NOT NULL,
    status       TEXT NOT NULL,
    source       TEXT NOT NULL DEFAULT '',
    t_min        REAL,
    t_max        REAL,
    error        TEXT NOT NULL DEFAULT '',
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (sid, at, sha256)
);

CREATE TABLE IF NOT EXISTS roi_samples (
    sid          TEXT NOT NULL,
    roi          TEXT NOT NULL,
    at           TIMESTAMPTZ NOT NULL,
    frame_sha256 TEXT NOT NULL,
    max_c        REAL NOT NULL,
    mean_c       REAL NOT NULL,
    p95_c        REAL NOT NULL,
    baseline_c   REAL,
    spread_c     REAL,
    z            REAL,
    anomalous    BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY (sid, roi, at)
);

CREATE TABLE IF NOT EXISTS hotspots (
    id           TEXT PRIMARY KEY,
    volcano      TEXT NOT NULL,
    source       TEXT NOT NULL,
    satellite    TEXT NOT NULL,
    acquired_at  TIMESTAMPTZ NOT NULL,
    lat          DOUBLE PRECISION NOT NULL,
    lon          DOUBLE PRECISION NOT NULL,
    distance_km  REAL NOT NULL,
    brightness_k REAL,
    frp_mw       REAL,
    confidence   TEXT NOT NULL DEFAULT '',
    daynight     TEXT NOT NULL DEFAULT '',
    import_id    TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hotspots_volcano_at ON hotspots (volcano, acquired_at DESC);

CREATE TABLE IF NOT EXISTS hotspot_imports (
    id         TEXT PRIMARY KEY,
    origin     TEXT NOT NULL,
    filename   TEXT NOT NULL,
    rows       INTEGER NOT NULL,
    matched    INTEGER NOT NULL,
    inserted   INTEGER NOT NULL,
    duplicates INTEGER NOT NULL,
    rejected   INTEGER NOT NULL,
    errors     JSONB NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS insar_datasets (
    id            TEXT PRIMARY KEY,
    volcano       TEXT NOT NULL,
    title         TEXT NOT NULL,
    kind          TEXT NOT NULL,
    unit          TEXT NOT NULL,
    direction     TEXT NOT NULL DEFAULT '',
    heading_deg   REAL,
    incidence_deg REAL,
    west          DOUBLE PRECISION NOT NULL,
    south         DOUBLE PRECISION NOT NULL,
    east          DOUBLE PRECISION NOT NULL,
    north         DOUBLE PRECISION NOT NULL,
    width         INTEGER NOT NULL,
    height        INTEGER NOT NULL,
    grid_width    INTEGER NOT NULL,
    grid_height   INTEGER NOT NULL,
    notes         TEXT NOT NULL DEFAULT '',
    filename      TEXT NOT NULL DEFAULT '',
    created_by    TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS insar_datasets_volcano ON insar_datasets (volcano, created_at DESC);

CREATE TABLE IF NOT EXISTS insar_epochs (
    dataset_id   TEXT NOT NULL REFERENCES insar_datasets (id) ON DELETE CASCADE,
    idx          INTEGER NOT NULL,
    primary_date DATE,
    date         DATE NOT NULL,
    raster_key   TEXT NOT NULL,
    grid_key     TEXT NOT NULL,
    min          REAL,
    max          REAL,
    p02          REAL,
    p98          REAL,
    valid        REAL NOT NULL,
    PRIMARY KEY (dataset_id, idx)
);

CREATE TABLE IF NOT EXISTS alarm_history (
    id       BIGSERIAL PRIMARY KEY,
    key      TEXT NOT NULL,
    volcano  TEXT NOT NULL,
    kind     TEXT NOT NULL,
    subject  TEXT NOT NULL,
    peak     REAL NOT NULL,
    since    TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS alarm_history_open ON alarm_history (key) WHERE ended_at IS NULL;
