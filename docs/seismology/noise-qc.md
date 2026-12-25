# Stream quality and noise

The qc service (`platform/cmd/qc`, `platform/internal/qc`, port 8098) measures every waveform stream minute by minute,
raises quality flags, reads state of health from the digitisers' status text, and computes noise PSDs of seismic
channels. The Stream health app (`console/apps/stream-health`) shows the flags and holds the QC tuning. The Stations
app (`console/apps/stations`) shows state of health and the noise PSDs. The API is `contracts/openapi/qc.yaml`.

## Inputs and outputs

- **In:** every replica reads all of `waveform.mseed.v1`: every partition, no consumer group. A message's Kafka time
  counts as the record's arrival.
- **Out:** three ClickHouse tables, written only by the leader (`LEADER_LEASE`): `qc_minute` (one row per stream and
  minute), `qc_soh` (state-of-health readings) and `qc_psd` (noise PSD segments). Each keeps 400 days.
- **Postgres** (`QC_DATABASE_URL`): `qc_settings` (the tuning) and `qc_psd_backfill` (backfill jobs).
- **Readers:** the health service (`HEALTH_QC_URL`) and the twin (`TWIN_QC_URL`) read the flags and state of health.
  Health incidents go on to the alarm board (see [alarms.md](../duty/alarms.md)).

## Minutes and flags

For each stream and UTC minute, QC keeps the samples received against those expected, gaps, min, max, mean, RMS,
clipped samples (at 99.5 % of 24-bit full scale, or at any lower limit that cuts three or more peaks off flat), flatness, and a histogram of latency from each record's last sample to its arrival. A minute is final
`grace` after it ends (2 min by default). Later records still reach the archive but not that minute, so QC measures
realtime completeness. Every 10 s the service closes the finished minutes and updates the flags.

- **Faults:** `flatline`, `clipping`, `dead` (RMS under `dead_factor` times the baseline for `dead_minutes`),
  `gps-unlocked` (longer than `gps.unlocked_after`).
- **Warnings:** `incomplete` (availability under `incomplete_below`), `latency` (p95 above `latency_warn_s`).
- **Information:** `noise-high` (RMS above `high_factor` times the baseline). High amplitude is never a fault. At a
  volcano it is usually the signal.

The baseline is the median RMS of the stream's recent normal minutes, so each sensor is judged against itself. On
start, the service loads 7 days of `qc_minute` to seed the baselines. Streams slower than `min_rate_hz` (derived
products such as RSAM) are skipped.

`GET /v1/qc/report` gives acceptance figures per stream for a period: realtime share, completeness within one hour
(from the object-store archive index, when there is one) and latency p95/p99. The targets are 99.95 % completeness,
p95 at most 5 s and p99 at most 15 s.

## State of health

QC reads battery voltage, temperature and mass positions per station from the status text in the LOG stream. Regular
expressions in the tuning (`soh.*_re`) pick out the numbers, and the same applies to GPS lock (`gps.locked_re`,
`gps.unlocked_re`). The default limits are a battery warning under 12.0 V and a fault under 11.5 V, temperature
outside −5 to 55 °C, mass positions beyond 50 %, and readings stale after 15 min. `GET /v1/qc/streams` carries `soh`
per station. `GET /v1/qc/soh` returns one station's readings over time.

## Noise PSDs

`platform/internal/ppsd` computes probabilistic PSDs (McNamara and Buland) the way ObsPy's PPSD does:
1. A segment is one hour of a channel, and a new one starts every half hour.
2. Its PSD is the mean of tapered FFT spectra (Welch, windows overlapping by three quarters). It is corrected with the
   registry's response to ground acceleration and averaged over a full octave at every eighth of an octave. Units are
   dB relative to 1 (m/s²)²/Hz.
3. A segment is kept when it covers at least `noise.min_coverage` of the hour's windows (0.75).
4. The PPSD over a period is the histogram of its segments in 1 dB bins, read against Peterson's NLNM and NHNM.

Every replica computes the PSDs from the records it already reads. The leader stores them in `qc_psd`. The flags read
the median of the segments from the last `noise.flag_hours` (6):
- `psd-dead` when the median is below the NLNM at `dead_below_nlnm_pct` of periods;
- `psd-noisy` when it is above the NHNM at `noisy_above_nhnm_pct` of periods.

Band levels are reported for `noise.bands`: by default cultural (0.1–1 s) and the secondary (2–8 s) and primary
(10–20 s) microseisms.

Endpoints: `GET /v1/qc/noise` gives every channel's median against the models. `GET /v1/qc/noise/ppsd` gives one
channel's histogram, percentiles, time of day and band series.

**Backfill.** An operator can compute missing segments for past days from the archive. QC reads it through FDSN
dataselect as `service:qc` (`QC_FDSNWS_URL`, `QC_SERVICE_TOKEN_FILE`; without them there is no backfill). Only the
leader runs it, one channel chunk at a time. It skips half hours already stored, saves its cursor in
`qc_psd_backfill`, and a new leader resumes it. At most one job is queued or running.

## In the console

- **Stream health:** the flags per stream and the QC tuning page (`qc-tuning`). The tuning page also has the noise
  tuning and the backfill.
- **Stations → Station noise:** every channel's median PSD against the models. The station page's Noise tab shows the PPSD,
  the time-of-day chart and the band levels.
- **Stations** and the **Digital twin** also show state of health (see [twin.md](../analysis/twin.md)).

## Settings

The tuning is one settings document (kind `qc.tuning`, scope `default`) in `qc_settings`. It is re-read every
`SETTINGS_INTERVAL` (5s) and applied without a restart. It covers the thresholds above, the GPS and state-of-health
patterns and limits, and the noise block. On first start, `QC_SEED` (`deploy/local/config/qc.json`) seeds it. Without
`QC_DATABASE_URL`, the tuning is kept in `QC_SETTINGS_FILE` (development only). See
[../architecture/settings.md](../architecture/settings.md).

Other environment variables are listed at the top of `platform/cmd/qc/main.go`: `QC_ADDR`, `KAFKA_BROKERS`, the
ClickHouse connection, `CLICKHOUSE_MIGRATE`, `QC_MIGRATE`, `INVENTORY_REGISTRY_URL` and `INVENTORY_REGISTRY_TOKEN`
(required: expected rates and responses), the auth and OpenFGA settings, `QC_BACKFILL_MAX_DAYS` (30) and
`QC_BACKFILL_PAUSE` (500ms). `qc migrate up|status|check` applies or checks the Postgres migrations.

## Permissions

These are in the `qc.*` section of `contracts/authz/permissions.yaml` (see [../architecture/auth.md](../architecture/auth.md)):
- `qc.streams.read` (stream viewer): streams, minutes and noise;
- `qc.stations.read` (station viewer): state of health;
- `qc.reports.read` (platform viewer): the report;
- `qc.settings.read` and `qc.settings.update` (platform viewer and operator): the tuning and the backfill list;
- `qc.noise.backfill` (operator): starting and cancelling a backfill.

Lists are filtered to the streams and stations the caller may read. The Stream health app declares the settings and
backfill permissions. The Stations app declares `qc.streams.read` and `qc.stations.read`.

## Running it

- **Locally:** `scripts/local/demo.sh up` starts qc on :8098 with Postgres and a `service:qc` token for the backfill.
  `scripts/local/seed-soh-history.py` writes 14 days of sample state of health into `qc_soh`, so the twin has history to
  forecast from.
- **Tests:** `make test` (or `go test ./internal/qc/ ./internal/ppsd/ ./cmd/qc/` in `platform`). In
  `internal/ppsd`, `obspy_test.go` checks that the median PSD of a synthetic channel matches ObsPy's PPSD within
  1 dB (reference made by `testdata/ppsd_ref.py`). See
  [../getting-started/testing.md](../getting-started/testing.md).
- **In the cluster:** `deploy/k8s/base/qc`. A migration Job runs first.
