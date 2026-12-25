-- Desired configuration per station with its version, the latest heartbeat per station, and the latest status pushed
-- by each gateway.

CREATE TABLE IF NOT EXISTS device_desired (
    station_id TEXT PRIMARY KEY,
    version    BIGINT NOT NULL,
    state      JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The station as its last heartbeat reported it: its drivers and local programs, the build platform its agent runs
-- on and which agent (standard, or a custom agent's flavor), where it is with an agent update and remote access,
-- what its camera buffers hold and where it is with each clip request.
CREATE TABLE IF NOT EXISTS device_heartbeats (
    station_id    TEXT PRIMARY KEY,
    last_seen     TIMESTAMPTZ NOT NULL,
    pending_bytes BIGINT NOT NULL,
    agent_version TEXT NOT NULL,
    components    JSONB NOT NULL DEFAULT '[]',
    platform      TEXT NOT NULL DEFAULT '',
    update_status JSONB,
    programs      JSONB NOT NULL DEFAULT '[]',
    remote_access JSONB,
    flavor        TEXT NOT NULL DEFAULT '',
    recordings    JSONB NOT NULL DEFAULT '[]',
    clips         JSONB NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS device_gateways (
    gateway_id  TEXT PRIMARY KEY,
    received_at TIMESTAMPTZ NOT NULL,
    status      JSONB NOT NULL
);
