-- migrate:allow blocking-index
-- The indexes are created with their tables, which are empty, so nothing waits on them.

-- Remote-access grants: one row per signed SSH certificate; neither the key nor the certificate is kept.
CREATE TABLE IF NOT EXISTS access_grants (
    id          TEXT PRIMARY KEY,
    subject     TEXT NOT NULL,
    target      TEXT NOT NULL,
    reason      TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    serial      TEXT NOT NULL,
    key_id      TEXT NOT NULL,
    principal   TEXT NOT NULL,
    issued_at   TIMESTAMPTZ NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    revoked_at  TIMESTAMPTZ,
    revoked_by  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS access_grants_issued ON access_grants (issued_at DESC);
CREATE INDEX IF NOT EXISTS access_grants_revoked ON access_grants (expires_at) WHERE revoked_at IS NOT NULL;

-- Station remote-access sessions. The certificate of each is a row in access_grants (grant_id); the join keys are
-- kept only as Headscale's key IDs.
CREATE TABLE IF NOT EXISTS access_station_sessions (
    id           TEXT PRIMARY KEY,
    station      TEXT NOT NULL,
    grant_id     TEXT NOT NULL,
    subject      TEXT NOT NULL,
    reason       TEXT NOT NULL,
    hostname     TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL,
    until        TIMESTAMPTZ NOT NULL,
    ended_at     TIMESTAMPTZ,
    ended_by     TEXT NOT NULL DEFAULT '',
    joins        INTEGER NOT NULL DEFAULT 0,
    last_join_at TIMESTAMPTZ,
    join_key_ids TEXT[] NOT NULL DEFAULT '{}',
    cleaned_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS access_station_sessions_station ON access_station_sessions (station, created_at DESC);
CREATE INDEX IF NOT EXISTS access_station_sessions_uncleaned ON access_station_sessions (until) WHERE cleaned_at IS NULL;
