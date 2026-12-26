-- migrate:allow blocking-index
-- The indexes are created with their tables, which are empty, so nothing waits on them.

-- Users sign in with email. Addresses are stored lower-cased, so lookups are case-insensitive.
-- password_temporary_until is set while the password is one an administrator handed out: until it is replaced, it opens
-- only the step that replaces it.
CREATE TABLE IF NOT EXISTS users (
    id                       BIGSERIAL PRIMARY KEY,
    email                    TEXT NOT NULL UNIQUE,
    display_name             TEXT NOT NULL DEFAULT '',
    password_hash            TEXT NOT NULL,
    password_temporary_until TIMESTAMPTZ,
    disabled                 BOOLEAN NOT NULL DEFAULT FALSE,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at               TIMESTAMPTZ
);

-- One small square JPEG per user, re-encoded by IAM so no camera or location metadata is kept.
CREATE TABLE IF NOT EXISTS user_avatars (
    user_id    BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    content    BYTEA NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Console preferences that follow a person across browsers: their favourite apps, in their order.
CREATE TABLE IF NOT EXISTS user_preferences (
    user_id       BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    favorite_apps JSONB NOT NULL DEFAULT '[]',
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Memberships, roles and app access are relationships in the authorization model; a group keeps only its name here.
CREATE TABLE IF NOT EXISTS groups (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every token IAM issues; the token itself is never stored. A signed token carries its row id (jti "st-<id>"), and
-- services refuse the revoked, unexpired ones.
CREATE TABLE IF NOT EXISTS service_tokens (
    id         BIGSERIAL PRIMARY KEY,
    subject    TEXT NOT NULL,
    issued_by  TEXT NOT NULL,
    issued_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    revoked_by TEXT,
    kind       TEXT NOT NULL DEFAULT 'service'
);

-- The audit trail of every service. entry_id is the sender's own id for an entry, so one sent twice is kept once.
-- IAM numbers the entries without gaps (seq) and seals each together with the one before it, with a key that is not
-- in the database (audit_seal.go). A row without them was not written by IAM.
CREATE TABLE IF NOT EXISTS audit_events (
    id       BIGSERIAL PRIMARY KEY,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    service  TEXT NOT NULL DEFAULT 'iam',
    entry_id TEXT,
    actor    TEXT NOT NULL,
    via      TEXT NOT NULL DEFAULT '',
    action   TEXT NOT NULL,
    target   TEXT NOT NULL,
    detail   TEXT NOT NULL DEFAULT '',
    seq      BIGINT UNIQUE,
    seal     BYTEA
);
CREATE INDEX IF NOT EXISTS audit_events_at ON audit_events (at DESC);
CREATE INDEX IF NOT EXISTS audit_events_actor ON audit_events (actor, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_action ON audit_events (action, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_service ON audit_events (service, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS audit_events_entry ON audit_events (entry_id) WHERE entry_id IS NOT NULL;

CREATE OR REPLACE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'the audit trail is append-only' USING ERRCODE = '55000';
END $$;
DROP TRIGGER IF EXISTS audit_events_append_only ON audit_events;
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
    FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();
DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit_events;
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
    FOR EACH STATEMENT EXECUTE FUNCTION audit_events_append_only();

-- The last sealed entry. Its row lock puts entries in one order.
CREATE TABLE IF NOT EXISTS audit_head (
    id   SMALLINT PRIMARY KEY CHECK (id = 1),
    seq  BIGINT NOT NULL,
    seal BYTEA NOT NULL
);
INSERT INTO audit_head (id, seq, seal) VALUES (1, 0, '') ON CONFLICT (id) DO NOTHING;

-- One versioned document an administrator edits from the console.
CREATE TABLE IF NOT EXISTS platform_settings (
    id         SMALLINT PRIMARY KEY CHECK (id = 1),
    document   JSONB NOT NULL DEFAULT '{}'::jsonb,
    version    INT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by TEXT NOT NULL DEFAULT ''
);
INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- External apps registered by administrators at runtime. manifest is kept as submitted; permissions are those the
-- administrator approved for this version.
CREATE TABLE IF NOT EXISTS external_apps (
    id            TEXT PRIMARY KEY,
    manifest      JSONB NOT NULL DEFAULT '{}'::jsonb,
    version       TEXT NOT NULL DEFAULT '',
    permissions   TEXT[] NOT NULL DEFAULT '{}',
    enabled       BOOLEAN NOT NULL DEFAULT true,
    registered_by TEXT NOT NULL DEFAULT '',
    registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    approved_by   TEXT NOT NULL DEFAULT '',
    approved_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- People's sign-ins. Every token made from one carries its id (sid); services refuse those of an ended session.
CREATE TABLE IF NOT EXISTS user_sessions (
    id           TEXT PRIMARY KEY,
    user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL,
    method       TEXT NOT NULL,
    ip           TEXT NOT NULL DEFAULT '',
    user_agent   TEXT NOT NULL DEFAULT '',
    ended_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS user_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS user_sessions_expires ON user_sessions (expires_at);

-- Second factors. A passkey row holds the WebAuthn credential (public key, signature counter, flags): nothing
-- secret. A TOTP secret is sealed with the MFA key; recovery codes are kept only as keyed hashes.
CREATE TABLE IF NOT EXISTS user_passkeys (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    credential_id BYTEA NOT NULL UNIQUE,
    name          TEXT NOT NULL DEFAULT '',
    credential    JSONB NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS user_passkeys_user ON user_passkeys (user_id);

CREATE TABLE IF NOT EXISTS user_totp (
    user_id       BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret_sealed TEXT NOT NULL,
    last_step     BIGINT NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_recovery_codes (
    id        BIGSERIAL PRIMARY KEY,
    user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash BYTEA NOT NULL,
    used_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS user_recovery_codes_user ON user_recovery_codes (user_id);

-- A ticket proves the password was right, for the second step of a sign-in (verify), a forced first enrolment
-- (enrol) or replacing a temporary password (password). A challenge is one WebAuthn ceremony or a TOTP secret awaiting
-- its first code. Both are single-use, short-lived and stored by the SHA-256 of their value, so every replica can
-- finish what another began.
CREATE TABLE IF NOT EXISTS mfa_tickets (
    id_hash    BYTEA PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose    TEXT NOT NULL,
    attempts   INT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS mfa_tickets_expires ON mfa_tickets (expires_at);

CREATE TABLE IF NOT EXISTS mfa_challenges (
    id_hash    BYTEA PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose    TEXT NOT NULL,
    data       TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS mfa_challenges_expires ON mfa_challenges (expires_at);
