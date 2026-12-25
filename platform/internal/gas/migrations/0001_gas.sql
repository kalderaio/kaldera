-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- Gas collections, one JSONB document per row.

CREATE TABLE IF NOT EXISTS gas_instruments (
    id         TEXT PRIMARY KEY,
    volcano_id TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gas_instruments_volcano_id ON gas_instruments (volcano_id);

CREATE TABLE IF NOT EXISTS gas_scans (
    id            TEXT PRIMARY KEY,
    volcano_id    TEXT NOT NULL DEFAULT '',
    instrument_id TEXT NOT NULL DEFAULT '',
    sort_at       TEXT NOT NULL DEFAULT '',
    doc           JSONB NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gas_scans_volcano_id ON gas_scans (volcano_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_scans_instrument_id ON gas_scans (instrument_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_scans_sort_at ON gas_scans (sort_at DESC);

CREATE TABLE IF NOT EXISTS gas_scan_profiles (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS gas_traverses (
    id         TEXT PRIMARY KEY,
    volcano_id TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gas_traverses_volcano_id ON gas_traverses (volcano_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_traverses_sort_at ON gas_traverses (sort_at DESC);

CREATE TABLE IF NOT EXISTS gas_readings (
    id            TEXT PRIMARY KEY,
    volcano_id    TEXT NOT NULL DEFAULT '',
    instrument_id TEXT NOT NULL DEFAULT '',
    sort_at       TEXT NOT NULL DEFAULT '',
    doc           JSONB NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gas_readings_volcano_id ON gas_readings (volcano_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_readings_instrument_id ON gas_readings (instrument_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_readings_sort_at ON gas_readings (sort_at DESC);

CREATE TABLE IF NOT EXISTS gas_fumaroles (
    id         TEXT PRIMARY KEY,
    volcano_id TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gas_fumaroles_volcano_id ON gas_fumaroles (volcano_id);

CREATE TABLE IF NOT EXISTS gas_campaigns (
    id         TEXT PRIMARY KEY,
    volcano_id TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gas_campaigns_volcano_id ON gas_campaigns (volcano_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_campaigns_sort_at ON gas_campaigns (sort_at DESC);

CREATE TABLE IF NOT EXISTS gas_samples (
    id          TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL DEFAULT '',
    fumarole_id TEXT NOT NULL DEFAULT '',
    sort_at     TEXT NOT NULL DEFAULT '',
    doc         JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gas_samples_campaign_id ON gas_samples (campaign_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_samples_fumarole_id ON gas_samples (fumarole_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_samples_sort_at ON gas_samples (sort_at DESC);

CREATE TABLE IF NOT EXISTS gas_thresholds (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS gas_alarms (
    id         TEXT PRIMARY KEY,
    volcano_id TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gas_alarms_volcano_id ON gas_alarms (volcano_id, sort_at DESC);
CREATE INDEX IF NOT EXISTS gas_alarms_sort_at ON gas_alarms (sort_at DESC);
