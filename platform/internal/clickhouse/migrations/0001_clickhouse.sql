-- Telemetry observations: one row per (station, channel, seq); retries collapse on merge.
CREATE TABLE IF NOT EXISTS observations
(
    station_id  LowCardinality(String),
    channel_id  LowCardinality(String),
    seq         UInt64,
    ts          DateTime64(6, 'UTC'),
    value       Float64,
    unit        LowCardinality(String),
    quality     UInt32,
    ingested_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toYYYYMMDD(ts)
ORDER BY (station_id, channel_id, seq);

-- Waveform records in the object store: one row per distinct record, its identity (stream, start, sample count, CRC)
-- and where its bytes are (object key, byte offset, length). Rows written twice by a replayed batch collapse on merge,
-- and readers use FINAL. Two rows with the same stream, start and sample count but different CRCs are a conflict,
-- kept and reported, never hidden.
CREATE TABLE IF NOT EXISTS waveform_index
(
    sid       LowCardinality(String),
    start     DateTime64(9, 'UTC'),
    end       DateTime64(9, 'UTC'),
    samples   UInt32,
    crc       UInt32,
    object    String,
    offset    UInt64,
    length    UInt32,
    stored_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(stored_at)
PARTITION BY toYYYYMM(start)
ORDER BY (sid, start, samples, crc);

-- Segment files (GNSS RINEX, camera images, spectra): one row per stored file. The bytes are in the object store at
-- key; the same file recorded twice collapses on merge.
CREATE TABLE IF NOT EXISTS segment_index
(
    sid         LowCardinality(String),
    start       DateTime64(3, 'UTC'),
    end         DateTime64(3, 'UTC'),
    format      LowCardinality(String),
    size        UInt64,
    sha256      FixedString(64),
    key         String,
    producer    LowCardinality(String),
    received_at DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(received_at)
PARTITION BY toYYYYMM(start)
ORDER BY (sid, start, sha256);

-- Per-minute stream quality, written by the qc service. One row per stream and UTC minute; a recomputed minute
-- replaces the earlier row on merge (readers use FINAL). latency_hist counts records per latency bucket
-- (qc.LatencyBuckets, then overflow), so p95 and p99 over any period are sums of histograms, not averages.
CREATE TABLE IF NOT EXISTS qc_minute
(
    sid          LowCardinality(String),
    minute       DateTime('UTC'),
    sample_rate  Float64,
    expected     UInt32,
    samples      UInt32,
    gaps         UInt16,
    min          Int32,
    max          Int32,
    mean         Float64,
    rms          Float64,
    clipped      UInt32,
    flat         UInt8,
    latency_hist Array(UInt32),
    latency_max  Float32,
    computed_at  DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(computed_at)
PARTITION BY toYYYYMM(minute)
ORDER BY (sid, minute)
TTL minute + INTERVAL 400 DAY;

-- Station state of health from the digitisers' status text: one row per status block that carried readings. NULL
-- where a block did not report a value.
CREATE TABLE IF NOT EXISTS qc_soh
(
    station       LowCardinality(String),
    at            DateTime64(3, 'UTC'),
    battery_v     Nullable(Float32),
    temperature_c Nullable(Float32),
    mass_pos      Map(String, Float32),
    stored_at     DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(stored_at)
PARTITION BY toYYYYMM(at)
ORDER BY (station, at)
TTL toDateTime(at) + INTERVAL 400 DAY;

-- Noise PSD per seismic channel, written by the qc service: one row per channel and segment start (every half hour).
-- db holds tenths of a dB rel. 1 (m/s²)²/Hz from grid period k0 on, -32768 where undefined.
CREATE TABLE IF NOT EXISTS qc_psd
(
    sid         LowCardinality(String),
    start       DateTime('UTC'),
    k0          Int16,
    db          Array(Int16),
    response    LowCardinality(String),
    windows     UInt16,
    computed_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(computed_at)
PARTITION BY toYYYYMM(start)
ORDER BY (sid, start)
TTL start + INTERVAL 400 DAY;

-- The TTL the retention job last applied to each table, so it changes a TTL only when the policy changes (a changed
-- TTL is recalculated over every existing part). A newer row replaces the older on merge.
CREATE TABLE IF NOT EXISTS retention_applied
(
    table_name String,
    ttl        String,
    applied_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(applied_at)
ORDER BY table_name;
