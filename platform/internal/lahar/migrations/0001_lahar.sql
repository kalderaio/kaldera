-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- The lahar service's collections. Each row keeps a whole document (a river, downstream point, gauge,
-- detector, flow detection, lahar, alarm record); the other columns copy the fields it is found and ordered by.
-- Readings are rain per gauge and amplitude per detector, one row per source and time.

CREATE TABLE IF NOT EXISTS lahar_rivers (
    id         TEXT PRIMARY KEY,
    volcano_id TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lahar_rivers_volcano_id ON lahar_rivers (volcano_id);

CREATE TABLE IF NOT EXISTS lahar_points (
    id         TEXT PRIMARY KEY,
    river_id   TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lahar_points_river_id ON lahar_points (river_id);

CREATE TABLE IF NOT EXISTS lahar_gauges (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lahar_detectors (
    id         TEXT PRIMARY KEY,
    river_id   TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lahar_detectors_river_id ON lahar_detectors (river_id);

CREATE TABLE IF NOT EXISTS lahar_flow_events (
    id         TEXT PRIMARY KEY,
    river_id   TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lahar_flow_events_river ON lahar_flow_events (river_id, sort_at DESC);

CREATE TABLE IF NOT EXISTS lahar_lahars (
    id         TEXT PRIMARY KEY,
    river_id   TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lahar_lahars_river ON lahar_lahars (river_id, sort_at DESC);

CREATE TABLE IF NOT EXISTS lahar_alarms (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lahar_settings (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lahar_readings (
    source TEXT NOT NULL,
    at     TIMESTAMPTZ NOT NULL,
    value  DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (source, at)
);
