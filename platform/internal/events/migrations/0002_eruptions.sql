-- Eruptions a person declared, and the proposals people turned down.
-- migrate:allow blocking-index
-- The indexes are created with their tables, which are empty, so nothing waits on them.

CREATE TABLE IF NOT EXISTS eruptions (
    id         UUID PRIMARY KEY,
    volcano    TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'declared' CHECK (status IN ('declared', 'withdrawn')),
    version    INT NOT NULL DEFAULT 1,
    began_at   TIMESTAMPTZ NOT NULL,
    ended_at   TIMESTAMPTZ CHECK (ended_at > began_at),
    note       TEXT NOT NULL DEFAULT '',
    alert_id   UUID REFERENCES alerts (id), -- the alert that proposed it, if one did
    began_by   TEXT NOT NULL,
    ended_by   TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS eruptions_one_ongoing ON eruptions (volcano) WHERE ended_at IS NULL AND status = 'declared';
CREATE INDEX IF NOT EXISTS eruptions_volcano_began ON eruptions (volcano, began_at DESC);

CREATE TABLE IF NOT EXISTS eruption_transitions (
    seq         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    eruption_id UUID NOT NULL REFERENCES eruptions (id) ON DELETE CASCADE,
    at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    transition  TEXT NOT NULL CHECK (transition IN ('declare', 'correct', 'end', 'resume', 'withdraw')),
    actor       TEXT NOT NULL,
    comment     TEXT NOT NULL DEFAULT '',
    document    JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS eruption_transitions_eruption ON eruption_transitions (eruption_id, seq);

CREATE TABLE IF NOT EXISTS eruption_dismissals (
    alert_id UUID PRIMARY KEY REFERENCES alerts (id) ON DELETE CASCADE,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor    TEXT NOT NULL
);

-- What people on duty saw or decided, in a line. Notes are only ever added; a correction is another note.
CREATE TABLE IF NOT EXISTS eruption_notes (
    id         UUID PRIMARY KEY,
    volcano    TEXT NOT NULL,
    at         TIMESTAMPTZ NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('seen', 'decided')),
    text       TEXT NOT NULL,
    author     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS eruption_notes_volcano_at ON eruption_notes (volcano, at DESC);
