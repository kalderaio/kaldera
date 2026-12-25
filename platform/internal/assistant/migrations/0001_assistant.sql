-- migrate:allow blocking-index
-- The indexes are created with their tables, which are empty, so nothing waits on them.

-- The assistant's settings, one versioned document per scope ("default"). Each change is a new row; the latest row
-- of a scope is current, and a NULL doc removes the scope.
CREATE TABLE IF NOT EXISTS assistant_settings (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

-- Conversations are read only by their owner. Deleting one, by the owner or by retention, deletes its turns, tool
-- results and drafts.
CREATE TABLE IF NOT EXISTS assistant_conversations (
    id         TEXT PRIMARY KEY,
    owner      TEXT NOT NULL,
    title      TEXT NOT NULL DEFAULT '',
    app        TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_conversations_owner ON assistant_conversations (owner, updated_at DESC);
CREATE INDEX IF NOT EXISTS assistant_conversations_updated ON assistant_conversations (updated_at);

CREATE TABLE IF NOT EXISTS assistant_turns (
    id               TEXT PRIMARY KEY,
    conversation_id  TEXT NOT NULL REFERENCES assistant_conversations (id) ON DELETE CASCADE,
    owner            TEXT NOT NULL,
    question         TEXT NOT NULL,
    context          JSONB,
    blocks           JSONB NOT NULL DEFAULT '[]',
    citations        JSONB NOT NULL DEFAULT '[]',
    status           TEXT NOT NULL,
    stop             TEXT NOT NULL DEFAULT '',
    provider         TEXT NOT NULL DEFAULT '',
    model            TEXT NOT NULL DEFAULT '',
    feedback         TEXT,
    feedback_reason  TEXT NOT NULL DEFAULT '',
    feedback_note    TEXT NOT NULL DEFAULT '',
    cancel_requested BOOLEAN NOT NULL DEFAULT false,
    created_at       TIMESTAMPTZ NOT NULL,
    finished_at      TIMESTAMPTZ,
    CONSTRAINT assistant_turns_status CHECK (status IN ('running', 'finished', 'cancelled', 'failed')),
    CONSTRAINT assistant_turns_feedback CHECK (feedback IN ('up', 'down'))
);
CREATE INDEX IF NOT EXISTS assistant_turns_conversation ON assistant_turns (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS assistant_turns_running ON assistant_turns (owner, created_at) WHERE status = 'running';

-- Each tool call of a turn: the route and parameters, never the token. result is the full redacted result that
-- blocks select from.
CREATE TABLE IF NOT EXISTS assistant_tool_calls (
    turn_id    TEXT NOT NULL REFERENCES assistant_turns (id) ON DELETE CASCADE,
    call_id    TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    tool       TEXT NOT NULL,
    op         TEXT NOT NULL DEFAULT '',
    route      TEXT NOT NULL DEFAULT '',
    params     JSONB NOT NULL DEFAULT '{}',
    ok         BOOLEAN NOT NULL,
    status     INTEGER NOT NULL DEFAULT 0,
    ms         INTEGER NOT NULL DEFAULT 0,
    digest     TEXT NOT NULL DEFAULT '',
    result     JSONB,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (turn_id, call_id)
);

-- Drafts a turn proposed. The model never saves one: a person's click does, and saved_as names what it became.
CREATE TABLE IF NOT EXISTS assistant_drafts (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES assistant_conversations (id) ON DELETE CASCADE,
    turn_id         TEXT NOT NULL REFERENCES assistant_turns (id) ON DELETE CASCADE,
    owner           TEXT NOT NULL,
    kind            TEXT NOT NULL,
    op              TEXT NOT NULL DEFAULT '',
    title           TEXT NOT NULL DEFAULT '',
    target          TEXT NOT NULL DEFAULT '',
    fields          JSONB NOT NULL,
    saved_as        TEXT NOT NULL DEFAULT '',
    saved_at        TIMESTAMPTZ,
    saving_until    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_drafts_turn ON assistant_drafts (turn_id);

-- One row per turn, without content, kept for retention.usage_days whatever happens to the conversation.
CREATE TABLE IF NOT EXISTS assistant_usage (
    id                 BIGSERIAL PRIMARY KEY,
    day                DATE NOT NULL,
    person             TEXT NOT NULL,
    provider           TEXT NOT NULL,
    model              TEXT NOT NULL DEFAULT '',
    turn_id            TEXT NOT NULL,
    turns              INTEGER NOT NULL DEFAULT 1,
    tool_calls         INTEGER NOT NULL DEFAULT 0,
    input_tokens       BIGINT NOT NULL DEFAULT 0,
    output_tokens      BIGINT NOT NULL DEFAULT 0,
    cache_read_tokens  BIGINT NOT NULL DEFAULT 0,
    cache_write_tokens BIGINT NOT NULL DEFAULT 0,
    cost               DOUBLE PRECISION NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS assistant_usage_day ON assistant_usage (day, person);
