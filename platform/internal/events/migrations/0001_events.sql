-- migrate:allow blocking-index
-- The indexes are created with their tables, which are empty, so building them blocks nothing.

-- Event types: the vocabulary administrators manage from the console. Every change is recorded.
CREATE TABLE IF NOT EXISTS event_types (
    code        TEXT PRIMARY KEY,
    name_en     TEXT NOT NULL,
    name_id     TEXT NOT NULL,
    color       TEXT NOT NULL,
    observation TEXT NOT NULL DEFAULT '',
    sort        INT NOT NULL,
    active      BOOLEAN NOT NULL DEFAULT true
);

INSERT INTO event_types (code, name_en, name_id, color, observation, sort) VALUES
    ('VTA', 'Deep volcano-tectonic', 'Vulkanik dalam', '#d6336c', '', 10),
    ('VTB', 'Shallow volcano-tectonic', 'Vulkanik dangkal', '#f76707', '', 20),
    ('MP', 'Multiphase', 'Fase banyak', '#3b5bdb', '', 30),
    ('LF', 'Low-frequency', 'Frekuensi rendah', '#e8a400', '', 40),
    ('ROCKFALL', 'Rockfall', 'Guguran', '#2f9e44', 'rockfall', 50),
    ('AWANPANAS', 'Pyroclastic density current', 'Awan panas guguran', '#c92a2a', 'pyroclastic_flow', 60),
    ('GASBURST', 'Gas burst', 'Hembusan', '#0ca678', 'volcanic_emission', 70),
    ('TREMOR', 'Tremor', 'Tremor', '#1c7ed6', '', 80),
    ('EXPLOSION', 'Explosion', 'Letusan', '#9c36b5', 'explosion', 90),
    ('TECT', 'Tectonic (local)', 'Tektonik lokal', '#5c7cfa', 'tectonic', 100),
    ('TELE', 'Teleseism', 'Tektonik jauh', '#748ffc', '', 110),
    ('LAHAR', 'Lahar', 'Lahar', '#795548', 'lahar', 120),
    ('SOUND', 'Sound', 'Suara', '#868e96', 'sound', 130),
    ('UNKNOWN', 'Unknown', 'Tidak diketahui', '#adb5bd', '', 140),
    ('AUTO', 'Automatic, unclassified', 'Otomatis, belum diklasifikasi', '#495057', '', 150)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS event_type_changes (
    seq      BIGSERIAL PRIMARY KEY,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor    TEXT NOT NULL,
    action   TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'reorder')),
    code     TEXT NOT NULL,
    document JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS event_type_changes_code ON event_type_changes (code, seq DESC);

-- Catalogues: every event belongs to one. Who may do what in a catalogue lives in the authorization service.
CREATE TABLE IF NOT EXISTS catalogues (
    id          TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('official', 'research', 'training', 'external')),
    volcanoes   TEXT[] NOT NULL DEFAULT '{}', -- empty: every volcano
    description TEXT NOT NULL DEFAULT '',
    visibility  TEXT NOT NULL DEFAULT 'members' CHECK (visibility IN ('members', 'platform')),
    settings    JSONB NOT NULL DEFAULT '{"automatic": []}'::jsonb,
    archived_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by  TEXT NOT NULL
);

INSERT INTO catalogues (id, name, kind, created_by) VALUES ('main', 'Main', 'official', 'platform')
ON CONFLICT (id) DO NOTHING;

-- The seismic event catalogue. Names follow QuakeML 1.2 where it has them.
CREATE TABLE IF NOT EXISTS events (
    id                         UUID PRIMARY KEY,
    volcano                    TEXT NOT NULL,
    time                       TIMESTAMPTZ NOT NULL,
    duration_s                 DOUBLE PRECISION NOT NULL CHECK (duration_s >= 0),
    type                       TEXT NOT NULL REFERENCES event_types (code),
    certainty                  TEXT NOT NULL DEFAULT 'known' CHECK (certainty IN ('known', 'suspected')),
    evaluation_mode            TEXT NOT NULL CHECK (evaluation_mode IN ('manual', 'automatic')),
    evaluation_status          TEXT NOT NULL
        CHECK (evaluation_status IN ('preliminary', 'confirmed', 'reviewed', 'final', 'rejected')),
    first_station              TEXT NOT NULL DEFAULT '',
    note                       TEXT NOT NULL DEFAULT '',
    method                     TEXT NOT NULL DEFAULT '',
    author                     TEXT NOT NULL,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    version                    INT NOT NULL DEFAULT 1,
    deleted_at                 TIMESTAMPTZ,
    magnitude                  DOUBLE PRECISION,
    magnitude_type             TEXT NOT NULL DEFAULT '',
    magnitude_method           TEXT NOT NULL DEFAULT '',
    energy_j                   DOUBLE PRECISION,
    energy_method              TEXT NOT NULL DEFAULT '',
    measured_at                TIMESTAMPTZ,
    classification             JSONB,
    magnitudes                 JSONB NOT NULL DEFAULT '[]'::jsonb,
    catalogue                  TEXT NOT NULL DEFAULT 'main' REFERENCES catalogues (id),
    derived_from               JSONB,
    author_principal           TEXT NOT NULL DEFAULT '',
    source                     JSONB,
    focal_mechanism            JSONB,
    preferred_origin_id        UUID, -- references origins, added below
    preferred_origin_by        TEXT NOT NULL DEFAULT '',
    magnitude_origin_id        UUID,
    preferred_moment_tensor_id UUID, -- references moment_tensors, added below
    preferred_moment_tensor_by TEXT NOT NULL DEFAULT ''
);

-- The catalogue is read by volcano (or catalogue and volcano) and time range, newest first, without deleted events.
CREATE INDEX IF NOT EXISTS events_volcano_time ON events (volcano, time DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS events_catalogue_volcano_time ON events (catalogue, volcano, time DESC, id DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS events_derived_from ON events ((derived_from ->> 'event')) WHERE derived_from IS NOT NULL;
-- An event imported from an external catalogue, once per source id.
CREATE UNIQUE INDEX IF NOT EXISTS events_source_id ON events (catalogue, (source ->> 'public_id'))
    WHERE source IS NOT NULL;

-- Every change, in order, and the outbox to Kafka. "measure" does not change the analyst's version, so it never
-- makes an analyst's open edit conflict.
CREATE TABLE IF NOT EXISTS event_revisions (
    seq      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id UUID NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    version  INT NOT NULL,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor    TEXT NOT NULL,
    action   TEXT NOT NULL,
    document JSONB NOT NULL,
    CONSTRAINT event_revisions_action_check CHECK (action IN
        ('create', 'update', 'delete', 'restore', 'measure', 'locate', 'classify', 'prefer', 'invert'))
);
CREATE INDEX IF NOT EXISTS event_revisions_event ON event_revisions (event_id, seq);

-- How far the Kafka publisher has got through event_revisions, so every change is published once, in order.
CREATE TABLE IF NOT EXISTS outbox_cursor (
    name TEXT PRIMARY KEY,
    seq  BIGINT NOT NULL
);

-- Picks stand on their own; an unassociated pick (used_by NULL) is kept for re-association.
CREATE TABLE IF NOT EXISTS pick_records (
    id            UUID PRIMARY KEY,
    catalogue     TEXT NOT NULL REFERENCES catalogues (id),
    volcano       TEXT NOT NULL,
    sid           TEXT NOT NULL,
    phase         TEXT NOT NULL CHECK (phase IN ('P', 'S', 'end')),
    time          TIMESTAMPTZ NOT NULL,
    uncertainty_s DOUBLE PRECISION,
    probability   DOUBLE PRECISION CHECK (probability >= 0 AND probability <= 1),
    polarity      TEXT NOT NULL DEFAULT '' CHECK (polarity IN ('', 'up', 'down', 'uncertain')),
    onset         TEXT NOT NULL DEFAULT '' CHECK (onset IN ('', 'impulsive', 'emergent')),
    mode          TEXT NOT NULL CHECK (mode IN ('manual', 'automatic')),
    author        TEXT NOT NULL,
    method        TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    used_by       UUID REFERENCES events (id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS pick_records_window ON pick_records (catalogue, volcano, time);

CREATE TABLE IF NOT EXISTS event_picks (
    event_id UUID NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    pick_id  UUID NOT NULL REFERENCES pick_records (id) ON DELETE CASCADE,
    PRIMARY KEY (event_id, pick_id)
);
CREATE INDEX IF NOT EXISTS event_picks_pick ON event_picks (pick_id);

-- Hypocentres: every origin is kept; the event names its preferred one.
CREATE TABLE IF NOT EXISTS origins (
    id                   UUID PRIMARY KEY,
    event_id             UUID NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    method               TEXT NOT NULL,
    time                 TIMESTAMPTZ NOT NULL,
    latitude             DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude            DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    depth_km             DOUBLE PRECISION NOT NULL,
    depth_type           TEXT NOT NULL DEFAULT 'from location'
        CHECK (depth_type IN ('from location', 'operator assigned')),
    semi_major_km        DOUBLE PRECISION,
    semi_minor_km        DOUBLE PRECISION,
    azimuth_deg          DOUBLE PRECISION,
    depth_uncertainty_km DOUBLE PRECISION,
    time_uncertainty_s   DOUBLE PRECISION,
    rms_s                DOUBLE PRECISION,
    azimuthal_gap_deg    DOUBLE PRECISION,
    used_phase_count     INT NOT NULL DEFAULT 0,
    used_station_count   INT NOT NULL DEFAULT 0,
    min_distance_km      DOUBLE PRECISION,
    earth_model          TEXT NOT NULL DEFAULT '',
    evaluation_mode      TEXT NOT NULL CHECK (evaluation_mode IN ('manual', 'automatic')),
    evaluation_status    TEXT NOT NULL DEFAULT 'preliminary',
    author               TEXT NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    based_on_version     INT NOT NULL,
    options              JSONB -- what the analyst located it with
);
CREATE INDEX IF NOT EXISTS origins_event ON origins (event_id);
CREATE INDEX IF NOT EXISTS origins_event_created ON origins (event_id, created_at DESC);

CREATE TABLE IF NOT EXISTS origin_arrivals (
    origin_id   UUID NOT NULL REFERENCES origins (id) ON DELETE CASCADE,
    pick_id     UUID NOT NULL REFERENCES pick_records (id),
    phase       TEXT NOT NULL,
    residual_s  DOUBLE PRECISION NOT NULL,
    distance_km DOUBLE PRECISION NOT NULL,
    azimuth_deg DOUBLE PRECISION NOT NULL,
    weight      DOUBLE PRECISION NOT NULL DEFAULT 1,
    PRIMARY KEY (origin_id, pick_id)
);
CREATE INDEX IF NOT EXISTS origin_arrivals_pick ON origin_arrivals (pick_id);

-- Relocation runs: a reviewer starts one, the locator works it, the reviewer accepts (its origins written) or
-- discards it.
CREATE TABLE IF NOT EXISTS relocation_runs (
    id             UUID PRIMARY KEY,
    catalogue      TEXT NOT NULL REFERENCES catalogues (id),
    volcano        TEXT NOT NULL,
    status         TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'accepted', 'discarded')),
    options        JSONB NOT NULL,
    selection      JSONB NOT NULL,
    event_ids      UUID[] NOT NULL,
    stage          TEXT NOT NULL DEFAULT '',
    progress_done  INTEGER NOT NULL DEFAULT 0,
    progress_total INTEGER NOT NULL DEFAULT 0,
    summary        JSONB,
    results        JSONB,
    error          TEXT NOT NULL DEFAULT '',
    created_by     TEXT NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    claimed_by     TEXT NOT NULL DEFAULT '',
    decided_by     TEXT NOT NULL DEFAULT '',
    decided_at     TIMESTAMPTZ,
    accepted       JSONB
);
CREATE INDEX IF NOT EXISTS relocation_runs_list ON relocation_runs (catalogue, volcano, created_at DESC);
CREATE INDEX IF NOT EXISTS relocation_runs_open ON relocation_runs (created_at) WHERE status IN ('queued', 'running');

-- Amplitudes, the magnitude application's and an analyst's, each tied to the origin it was computed on (NULL: none).
CREATE TABLE IF NOT EXISTS amplitudes (
    event_id          UUID NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    sid               TEXT NOT NULL,
    type              TEXT NOT NULL,
    value             DOUBLE PRECISION NOT NULL,
    unit              TEXT NOT NULL,
    begin_at          TIMESTAMPTZ NOT NULL,
    end_at            TIMESTAMPTZ NOT NULL,
    period_s          DOUBLE PRECISION,
    snr               DOUBLE PRECISION,
    method            TEXT NOT NULL,
    evaluation_mode   TEXT NOT NULL DEFAULT 'automatic' CHECK (evaluation_mode IN ('manual', 'automatic')),
    magnitude_type    TEXT NOT NULL DEFAULT '',
    station_magnitude DOUBLE PRECISION,
    excluded          BOOLEAN NOT NULL DEFAULT false,
    author            TEXT NOT NULL DEFAULT '',
    origin_id         UUID REFERENCES origins (id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS amplitudes_one ON amplitudes (event_id, sid, type, evaluation_mode,
    COALESCE(origin_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE IF NOT EXISTS moment_tensors (
    id              UUID PRIMARY KEY,
    event_id        UUID NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    origin_id       UUID REFERENCES origins (id) ON DELETE SET NULL,
    document        JSONB NOT NULL,
    evaluation_mode TEXT NOT NULL CHECK (evaluation_mode IN ('manual', 'automatic')),
    author          TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS moment_tensors_event ON moment_tensors (event_id, created_at DESC);

ALTER TABLE events ADD CONSTRAINT events_preferred_origin_id_fkey
    FOREIGN KEY (preferred_origin_id) REFERENCES origins (id) ON DELETE SET NULL;
ALTER TABLE events ADD CONSTRAINT events_preferred_moment_tensor_id_fkey
    FOREIGN KEY (preferred_moment_tensor_id) REFERENCES moment_tensors (id) ON DELETE SET NULL;

-- Versioned settings documents: each change is a new row and the latest row of a scope is current. Per volcano
-- (scope: its id; a NULL doc removes the volcano), and the alert routing (scope: routing).
CREATE TABLE IF NOT EXISTS events_volcano_settings (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

CREATE TABLE IF NOT EXISTS events_routing_settings (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

-- Hazard zone maps: one versioned settings document per volcano (scope: its id; a NULL doc removes the map).
CREATE TABLE IF NOT EXISTS events_hazard_settings (
    seq        BIGSERIAL PRIMARY KEY,
    scope      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    doc        JSONB,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note       TEXT NOT NULL DEFAULT '',
    UNIQUE (scope, version)
);

-- Activity alerts, with every transition (also the outbox to Kafka) and every notification sent for them.
CREATE TABLE IF NOT EXISTS alerts (
    id              UUID PRIMARY KEY,
    volcano         TEXT NOT NULL,
    rule_id         TEXT NOT NULL,
    name            TEXT NOT NULL,
    severity        TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    measure         TEXT NOT NULL,
    types           TEXT[] NOT NULL,
    window_s        INT NOT NULL,
    threshold       DOUBLE PRECISION NOT NULL,
    state           TEXT NOT NULL CHECK (state IN ('firing', 'resolved')),
    started_at      TIMESTAMPTZ NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL,
    resolved_at     TIMESTAMPTZ,
    below_since     TIMESTAMPTZ,
    value           DOUBLE PRECISION NOT NULL,
    peak            DOUBLE PRECISION NOT NULL,
    event_ids       UUID[] NOT NULL DEFAULT '{}',
    acknowledged_by TEXT NOT NULL DEFAULT '',
    acknowledged_at TIMESTAMPTZ
);
-- At most one open alert per rule.
CREATE UNIQUE INDEX IF NOT EXISTS alerts_one_firing ON alerts (volcano, rule_id) WHERE state = 'firing';
CREATE INDEX IF NOT EXISTS alerts_volcano_started ON alerts (volcano, started_at DESC);

CREATE TABLE IF NOT EXISTS alert_transitions (
    seq        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    alert_id   UUID NOT NULL REFERENCES alerts (id) ON DELETE CASCADE,
    at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    transition TEXT NOT NULL CHECK (transition IN ('firing', 'updated', 'acknowledged', 'resolved')),
    actor      TEXT NOT NULL,
    document   JSONB NOT NULL
);

-- Every notification to every channel, so a restart neither repeats nor loses one.
CREATE TABLE IF NOT EXISTS alert_deliveries (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    alert_id        UUID NOT NULL REFERENCES alerts (id) ON DELETE CASCADE,
    transition_seq  BIGINT,        -- the transition notified; NULL for an escalation
    transition      TEXT NOT NULL, -- firing, updated, acknowledged, resolved, or escalation
    route           TEXT NOT NULL,
    channel         TEXT NOT NULL,
    kind            TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts        INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_error      TEXT NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at         TIMESTAMPTZ
);
-- One notification per transition and channel, and one escalation per alert, route and channel.
CREATE UNIQUE INDEX IF NOT EXISTS alert_deliveries_once ON alert_deliveries (transition_seq, channel)
    WHERE transition_seq IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS alert_deliveries_escalation ON alert_deliveries (alert_id, route, channel)
    WHERE transition_seq IS NULL;
CREATE INDEX IF NOT EXISTS alert_deliveries_due ON alert_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS alert_deliveries_alert ON alert_deliveries (alert_id, id);

-- Eruptions a person declared, and the proposals people turned down.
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

-- Activity assessments (daily, weekly and special reports) and the volcano's alert level they decide.
CREATE TABLE IF NOT EXISTS assessments (
    id                 UUID PRIMARY KEY,
    volcano            TEXT NOT NULL,
    kind               TEXT NOT NULL CHECK (kind IN ('daily', 'weekly', 'special')),
    period_start       TIMESTAMPTZ NOT NULL,
    period_end         TIMESTAMPTZ NOT NULL CHECK (period_end > period_start),
    timezone           TEXT NOT NULL, -- the volcano's zone, in which the period's days are counted
    status             TEXT NOT NULL CHECK (status IN ('draft', 'in_review', 'published', 'withdrawn')),
    version            INT NOT NULL DEFAULT 1,
    author             TEXT NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    summary_id         TEXT NOT NULL DEFAULT '',
    summary_en         TEXT NOT NULL DEFAULT '',
    interpretation_id  TEXT NOT NULL DEFAULT '',
    interpretation_en  TEXT NOT NULL DEFAULT '',
    recommendations_id TEXT NOT NULL DEFAULT '',
    recommendations_en TEXT NOT NULL DEFAULT '',
    level              TEXT CHECK (level IN ('normal', 'waspada', 'siaga', 'awas')),
    level_before       TEXT CHECK (level_before IN ('normal', 'waspada', 'siaga', 'awas')),
    reviewer           TEXT NOT NULL DEFAULT '',
    self_published     BOOLEAN NOT NULL DEFAULT false,
    published_at       TIMESTAMPTZ,
    withdrawn_at       TIMESTAMPTZ,
    withdraw_reason    TEXT NOT NULL DEFAULT '',
    snapshot           JSONB NOT NULL
);
-- One daily or weekly report per volcano and period, unless withdrawn.
CREATE UNIQUE INDEX IF NOT EXISTS assessments_one_per_period ON assessments (volcano, kind, period_start)
    WHERE kind <> 'special' AND status <> 'withdrawn';
CREATE INDEX IF NOT EXISTS assessments_volcano_period ON assessments (volcano, period_start DESC);

-- Every transition, in order: the history shown with a report, and the outbox to Kafka.
CREATE TABLE IF NOT EXISTS assessment_transitions (
    seq           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    assessment_id UUID NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
    at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    transition    TEXT NOT NULL
        CHECK (transition IN ('create', 'update', 'refresh', 'submit', 'return', 'publish', 'withdraw')),
    actor         TEXT NOT NULL,
    comment       TEXT NOT NULL DEFAULT '',
    document      JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS assessment_transitions_assessment ON assessment_transitions (assessment_id, seq);

-- The alert level's history: each change, decided by a published assessment.
CREATE TABLE IF NOT EXISTS activity_levels (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    volcano       TEXT NOT NULL,
    level         TEXT NOT NULL CHECK (level IN ('normal', 'waspada', 'siaga', 'awas')),
    previous      TEXT CHECK (previous IN ('normal', 'waspada', 'siaga', 'awas')),
    at            TIMESTAMPTZ NOT NULL,
    assessment_id UUID NOT NULL REFERENCES assessments (id),
    decided_by    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_levels_volcano_at ON activity_levels (volcano, at DESC, id DESC);

-- Photos and documents people add to an event. Contents are kept once by hash, in the database so its backup covers
-- them; EXTERNAL because the accepted formats are compressed already.
CREATE TABLE IF NOT EXISTS event_file_contents (
    sha256  TEXT PRIMARY KEY,
    content BYTEA NOT NULL
);
ALTER TABLE event_file_contents ALTER COLUMN content SET STORAGE EXTERNAL;

CREATE TABLE IF NOT EXISTS event_files (
    id                 UUID PRIMARY KEY,
    event_id           UUID NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    kind               TEXT NOT NULL CHECK (kind IN ('photo', 'document')),
    filename           TEXT NOT NULL,
    content_type       TEXT NOT NULL,
    size               BIGINT NOT NULL,
    sha256             TEXT NOT NULL REFERENCES event_file_contents (sha256),
    captured_at        TIMESTAMPTZ,
    camera             TEXT NOT NULL DEFAULT '', -- the stream a camera picture was saved from
    metadata_stripped  BOOLEAN NOT NULL DEFAULT false,
    uploaded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    uploader           TEXT NOT NULL,
    uploader_principal TEXT NOT NULL,
    UNIQUE (event_id, sha256)
);
CREATE INDEX IF NOT EXISTS event_files_sha256 ON event_files (sha256);
