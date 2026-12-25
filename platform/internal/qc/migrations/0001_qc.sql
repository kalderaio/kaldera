-- migrate:allow blocking-index
-- The index is created with its table, which is empty, so nothing waits on it.

-- QC tuning, one versioned document per scope ("default"). Each change is a new row; the latest row of a scope is
-- current, and a NULL doc removes the scope.
CREATE TABLE IF NOT EXISTS qc_settings (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

-- Noise PSD archive backfills an operator asked for. At most one is queued or running; the leader runs it and keeps
-- its cursor (the channel in progress and where in it), so a new leader resumes where the old one stopped.
CREATE TABLE IF NOT EXISTS qc_psd_backfill (
    id            BIGSERIAL PRIMARY KEY,
    days          INTEGER NOT NULL,
    from_ts       TIMESTAMPTZ NOT NULL,
    to_ts         TIMESTAMPTZ NOT NULL,
    state         TEXT NOT NULL,
    requested_by  TEXT NOT NULL,
    requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at    TIMESTAMPTZ,
    finished_at   TIMESTAMPTZ,
    channels      INTEGER NOT NULL DEFAULT 0,
    channels_done INTEGER NOT NULL DEFAULT 0,
    cursor_sid    TEXT NOT NULL DEFAULT '',
    cursor_at     TIMESTAMPTZ,
    segments      BIGINT NOT NULL DEFAULT 0,
    error         TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS qc_psd_backfill_one_active ON qc_psd_backfill ((true)) WHERE state IN ('queued', 'running');
