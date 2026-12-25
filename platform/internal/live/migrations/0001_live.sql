-- migrate:allow blocking-index
-- The index is created with its table, which is empty, so nothing waits on it.

-- Camera feeds. The camera's password is sealed with the service's key, never stored plain.
CREATE TABLE IF NOT EXISTS live_feeds (
    id              TEXT PRIMARY KEY,
    site_id         TEXT NOT NULL,
    asset_id        TEXT NOT NULL DEFAULT '',
    label           TEXT NOT NULL,
    source_url      TEXT NOT NULL,
    username        TEXT NOT NULL DEFAULT '',
    password_sealed BYTEA,
    transport       TEXT NOT NULL DEFAULT 'automatic',
    updated_at      TIMESTAMPTZ NOT NULL,
    updated_by      TEXT NOT NULL,
    sub_source_url  TEXT NOT NULL DEFAULT '',
    warm            BOOLEAN NOT NULL DEFAULT false,
    jitter_ms       INTEGER NOT NULL DEFAULT 500,
    hls             BOOLEAN NOT NULL DEFAULT false,
    still_sid       TEXT NOT NULL DEFAULT ''
);

-- Player sessions, for playback quality; no viewer is kept.
CREATE TABLE IF NOT EXISTS live_sessions (
    feed_id        TEXT NOT NULL,
    at             TIMESTAMPTZ NOT NULL,
    transport      TEXT NOT NULL,
    stream         TEXT NOT NULL,
    warm           BOOLEAN NOT NULL DEFAULT false,
    first_frame_ms INTEGER,
    duration_ms    INTEGER NOT NULL DEFAULT 0,
    stalls         INTEGER NOT NULL DEFAULT 0,
    freeze_ms      INTEGER NOT NULL DEFAULT 0,
    rtt_ms         INTEGER,
    fps            DOUBLE PRECISION,
    width          INTEGER NOT NULL DEFAULT 0,
    height         INTEGER NOT NULL DEFAULT 0,
    keyframe_ms    INTEGER
);
CREATE INDEX IF NOT EXISTS live_sessions_at ON live_sessions (at);

CREATE TABLE IF NOT EXISTS live_settings (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    updated_by TEXT NOT NULL
);

-- Camera recordings: per-stream retention overrides, clip trigger rules, clip requests to stations' buffers, and the
-- record of every retention deletion. marks are how far each stream's sweep has gone.
CREATE TABLE IF NOT EXISTS live_retention_overrides (
    sid               TEXT PRIMARY KEY,
    cold_after_days   INTEGER,
    delete_after_days INTEGER,
    updated_by        TEXT NOT NULL,
    updated_at        TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS live_clip_rules (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS live_clips (
    id           TEXT PRIMARY KEY,
    sid          TEXT NOT NULL,
    station_id   TEXT NOT NULL DEFAULT '',
    from_at      TIMESTAMPTZ NOT NULL,
    to_at        TIMESTAMPTZ NOT NULL,
    reason       TEXT NOT NULL,
    ref          TEXT NOT NULL DEFAULT '',
    title        TEXT NOT NULL DEFAULT '',
    keep         BOOLEAN NOT NULL DEFAULT false,
    requested_by TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL,
    state        TEXT NOT NULL,
    state_reason TEXT NOT NULL DEFAULT '',
    files        INTEGER NOT NULL DEFAULT 0,
    sent         INTEGER NOT NULL DEFAULT 0,
    bytes        BIGINT NOT NULL DEFAULT 0,
    detail       TEXT NOT NULL DEFAULT '',
    updated_at   TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS live_clips_ref ON live_clips (sid, reason, ref) WHERE ref <> '';
CREATE INDEX IF NOT EXISTS live_clips_sid ON live_clips (sid, from_at);
CREATE INDEX IF NOT EXISTS live_clips_requested ON live_clips (requested_at);

CREATE TABLE IF NOT EXISTS live_deletions (
    id         BIGSERIAL PRIMARY KEY,
    sid        TEXT NOT NULL,
    sha256     TEXT NOT NULL,
    key        TEXT NOT NULL,
    start_at   TIMESTAMPTZ NOT NULL,
    size       BIGINT NOT NULL,
    class      TEXT NOT NULL,
    action     TEXT NOT NULL,
    state      TEXT NOT NULL,
    due_at     TIMESTAMPTZ NOT NULL,
    decided_at TIMESTAMPTZ NOT NULL,
    done_at    TIMESTAMPTZ,
    by_actor   TEXT NOT NULL,
    reason     TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS live_deletions_file ON live_deletions (sid, sha256, start_at) WHERE state IN ('pending', 'done');
CREATE INDEX IF NOT EXISTS live_deletions_due ON live_deletions (due_at) WHERE state = 'pending';

CREATE TABLE IF NOT EXISTS live_retention_marks (
    sid     TEXT NOT NULL,
    action  TEXT NOT NULL,
    through TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (sid, action)
);
