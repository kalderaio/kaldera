# similarity

Waveform similarity over HTTP (contracts/openapi/similarity.yaml, port 8121): repeating events grouped into
multiplet families by cross-correlation on each volcano's reference stations, template matching over continuous
data (batch runs and a continuous scan with the active templates), detections reported to the catalogue the way the
detectors report, and an alarm when a family's rate jumps. Tuning is the `similarity` block of each volcano's
settings in the events service (Settings → Volcanoes).

```sh
app.py serve                         # the API, the catalogue follower and the matching (default)
app.py migrate                       # apply database migrations
app.py backfill --days 7 [--force]   # process a range of the catalogue now
app.py bench --hours 24              # time the correlation on this machine
```

| Module | What it does |
|---|---|
| `xcorr.py` | Pair and sliding normalised cross-correlation, station stacking, MAD threshold, peaks |
| `cluster.py` | The linkage rule (single linkage at cc_threshold) and stable family ids |
| `multiplets.py`, `follower.py` | Windows on the reference stations, pairs, families; following the catalogue |
| `matcher.py`, `catalogue.py` | Templates, batch and continuous scans, detections into the catalogue |
| `alarms.py` | The family-rate alarm |
| `waves.py`, `settings.py`, `bench.py` | Waveforms from the platform, each volcano's settings, the benchmark |
| `api.py`, `server.py`, `authz.py` | Routes and rules, the HTTP server, permissions decided by IAM |
| `store.py`, `migrate.py`, `migrations/` | Postgres (and an in-memory store for tests) |

Tests: `pytest tests` (synthetic repeats with known families and template hits; Postgres with `TEST_POSTGRES_URL`).
