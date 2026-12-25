-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- Events and their reference-station windows, the pairs that correlate, families and memberships, templates,
-- template-matching runs with their detections and correlation traces, family-rate alarms and the audit trail.

CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
    id           TEXT PRIMARY KEY,
    volcano      TEXT NOT NULL,
    time         TIMESTAMPTZ NOT NULL,
    duration_s   DOUBLE PRECISION NOT NULL,
    type         TEXT NOT NULL,
    magnitude    DOUBLE PRECISION,
    amplitude    DOUBLE PRECISION,
    latitude     DOUBLE PRECISION,
    longitude    DOUBLE PRECISION,
    depth_km     DOUBLE PRECISION,
    version      INTEGER NOT NULL,
    signature    TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_volcano_time ON events (volcano, time);

-- One band-passed window per event and reference station, as little-endian float32.
CREATE TABLE IF NOT EXISTS windows (
    event_id  TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    station   TEXT NOT NULL,
    sid       TEXT NOT NULL,
    start     TIMESTAMPTZ NOT NULL,
    anchor    TIMESTAMPTZ NOT NULL,
    rate      DOUBLE PRECISION NOT NULL,
    predicted BOOLEAN NOT NULL,
    samples   BYTEA NOT NULL,
    PRIMARY KEY (event_id, station)
);

-- Every pair at or above the storage floor (0.5), so a family can be rebuilt at any threshold from 0.5 up.
CREATE TABLE IF NOT EXISTS pairs (
    volcano    TEXT NOT NULL,
    a          TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    b          TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    cc         DOUBLE PRECISION NOT NULL,
    stations   INTEGER NOT NULL,
    station_cc JSONB NOT NULL,
    lags       JSONB NOT NULL,
    PRIMARY KEY (a, b),
    CHECK (a < b)
);
CREATE INDEX IF NOT EXISTS pairs_volcano_cc ON pairs (volcano, cc);
CREATE INDEX IF NOT EXISTS pairs_b ON pairs (b);

CREATE TABLE IF NOT EXISTS families (
    id          TEXT PRIMARY KEY,
    volcano     TEXT NOT NULL,
    seq         BIGSERIAL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    label       TEXT NOT NULL DEFAULT '',
    note        TEXT NOT NULL DEFAULT '',
    master      TEXT,
    merged_into TEXT,
    ended_at    TIMESTAMPTZ,
    updated_by  TEXT NOT NULL DEFAULT '',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS families_volcano ON families (volcano);

CREATE TABLE IF NOT EXISTS memberships (
    event_id  TEXT PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
    family_id TEXT NOT NULL REFERENCES families (id),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS memberships_family ON memberships (family_id);

CREATE TABLE IF NOT EXISTS templates (
    id         TEXT PRIMARY KEY,
    volcano    TEXT NOT NULL,
    name       TEXT NOT NULL,
    source     TEXT NOT NULL CHECK (source IN ('family', 'event')),
    family_id  TEXT,
    event_id   TEXT,
    active     BOOLEAN NOT NULL,
    ref_time   TIMESTAMPTZ NOT NULL,
    duration_s DOUBLE PRECISION NOT NULL,
    rate       DOUBLE PRECISION NOT NULL,
    signature  TEXT NOT NULL,
    channels   JSONB NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS templates_volcano ON templates (volcano);

CREATE TABLE IF NOT EXISTS template_samples (
    template_id TEXT NOT NULL REFERENCES templates (id) ON DELETE CASCADE,
    station     TEXT NOT NULL,
    samples     BYTEA NOT NULL,
    PRIMARY KEY (template_id, station)
);

CREATE TABLE IF NOT EXISTS runs (
    id          TEXT PRIMARY KEY,
    volcano     TEXT NOT NULL,
    mode        TEXT NOT NULL CHECK (mode IN ('batch', 'continuous')),
    templates   JSONB NOT NULL,
    start_at    TIMESTAMPTZ NOT NULL,
    end_at      TIMESTAMPTZ NOT NULL,
    post        BOOLEAN NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    progress    DOUBLE PRECISION NOT NULL DEFAULT 0,
    cursor_at   TIMESTAMPTZ,
    stats       JSONB NOT NULL DEFAULT '{}',
    error       TEXT NOT NULL DEFAULT '',
    created_by  TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at  TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    heartbeat   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS runs_volcano ON runs (volcano, created_at);

CREATE TABLE IF NOT EXISTS detections (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    template_id     TEXT NOT NULL,
    volcano         TEXT NOT NULL,
    family_id       TEXT,
    time            TIMESTAMPTZ NOT NULL,
    cc              DOUBLE PRECISION NOT NULL,
    threshold       DOUBLE PRECISION NOT NULL,
    mad             DOUBLE PRECISION NOT NULL,
    stations        INTEGER NOT NULL,
    station_cc      JSONB NOT NULL,
    amplitude_ratio DOUBLE PRECISION,
    event_id        TEXT,
    outcome         TEXT NOT NULL
                    CHECK (outcome IN ('created', 'merged', 'matched', 'recorded', 'failed', 'retracted')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS detections_template_time ON detections (template_id, time);
CREATE INDEX IF NOT EXISTS detections_volcano_time ON detections (volcano, time);
CREATE INDEX IF NOT EXISTS detections_run ON detections (run_id);

-- The stacked correlation of a run's template, one maximum per step, as little-endian float16, per scanned chunk.
CREATE TABLE IF NOT EXISTS traces (
    run_id      TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    template_id TEXT NOT NULL,
    start_at    TIMESTAMPTZ NOT NULL,
    step_s      DOUBLE PRECISION NOT NULL,
    threshold   DOUBLE PRECISION NOT NULL,
    samples     BYTEA NOT NULL,
    PRIMARY KEY (run_id, template_id, start_at)
);

CREATE TABLE IF NOT EXISTS alarm_history (
    id        BIGSERIAL PRIMARY KEY,
    key       TEXT NOT NULL,
    volcano   TEXT NOT NULL,
    family_id TEXT NOT NULL,
    peak      DOUBLE PRECISION NOT NULL,
    since     TIMESTAMPTZ NOT NULL,
    ended_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS alarm_history_key ON alarm_history (key, since);

CREATE TABLE IF NOT EXISTS audit (
    seq      BIGSERIAL PRIMARY KEY,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor    TEXT NOT NULL,
    action   TEXT NOT NULL,
    resource TEXT NOT NULL,
    detail   TEXT NOT NULL DEFAULT ''
);
