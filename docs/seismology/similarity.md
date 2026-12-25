# Waveform similarity

The similarity service (`services/similarity`, Python with NumPy and SciPy, port 8121) and the Repeating events app in the
console (`console/apps/similarity`). It groups repeating events into multiplet families by cross-correlation on
each volcano's reference stations, scans continuous data with templates, reports template detections to the
catalogue the way the detectors do, and raises an alarm when a family's rate jumps. The API is
`contracts/openapi/similarity.yaml`; the console reaches it at `/api/similarity/`.

## Inputs and outputs

- **Catalogue:** the leader follows the main catalogue's change stream (`/v1/events/stream`). An event of a volcano
  with similarity on is processed once it is located, again when its picks or origin change, and forgotten when
  deleted. At start, and after a disconnection, it catches up `SIMILARITY_BACKFILL_HOURS` (72).
- **Waveforms and stations:** FDSN dataselect and station, as `service:similarity`.
- **Catalogue writes:** template detections are posted as AUTO, automatic, preliminary events with the SDK's
  `post_automatic` (method `template-v1`, a note naming the template, family and correlation, and a pick per matching
  station). An overlapping automatic event from another detector is merged into. An overlapping event an analyst made
  or confirmed is left alone; the detection only records it.
- **Postgres** (`SIMILARITY_DATABASE_URL`): `events`, `windows` (one band-passed float32 window per event and
  reference station), `pairs`, `families`, `memberships`, `templates`, `template_samples`, `runs`, `detections`,
  `traces`, `alarm_history` and `audit`.
- **Readers:** the alarms service polls `GET /v1/alarms` (`ALARMS_SIMILARITY_URL`) and raises one medium alarm per
  family. The Picker app reads `GET /v1/events/{id}` for an event's family and best-correlated events (see
  [seismic.md](seismic.md)). See [alarms.md](../duty/alarms.md).

## Families

Each located event gets one window per reference station, anchored on the station's pick of the volcano's `phase`
(P or S). A station without that pick is anchored on the arrival predicted from the origin (homogeneous velocity from
the volcano's location settings) and flagged as predicted. Windows are cut from a longer detrended, tapered and
band-passed stretch, so filter edges fall outside them.

Each event is correlated with the volcano's events within `lookback_days` either side. A pair's coefficient is the
peak of the normalised cross-correlation within `±max_lag_s`; the network value is the mean over the stations both
events have. Pairs at or above 0.5 are stored, so families can be rebuilt at any threshold from 0.5 up.

Two events are linked when the network value is at least `cc_threshold` over at least `min_stations` stations. A
family is a connected component with two or more events (single linkage), so the result does not depend on arrival
order. Family ids last across recomputations: a component keeps the id of the existing family it shares most members
with; families it absorbed are recorded as merged into it.

Changing the stations, channel, band, phase or window changes the signature and the events are processed again. A
changed threshold rebuilds the families from the stored pairs. Reviewers can label a family and recluster a volcano.

## Template matching

A template is a family's stack (members aligned on the master) or one event. A scan runs an hour of continuous data
at a time: each station's correlation is shifted by its moveout and the stations are averaged. A detection is a peak
above median + `match.mad_multiplier`·MAD of that chunk's stack, on at least `match.min_stations` stations.
Detections closer than a template's length keep the higher. The amplitude ratio to the template's event is kept, so a
relative magnitude is its log10.

- **Batch runs:** a reviewer queues templates (up to 20) over a range of at most 31 days, ending by now, and chooses
  whether the run posts. Any replica takes queued runs.
- **Continuous:** for each volcano, the leader scans with its active templates every `SIMILARITY_CONTINUOUS_EVERY`
  seconds (60; 0 turns it off), `match.lag_s` behind now. These detections post.

A detection the same template already made within its length is not repeated. A reviewer can retract a finished
run's posted events: only events still the service's own (automatic, preliminary, `template-v1` alone) are removed,
and the detections are marked retracted.

## The alarm

Per family, the events in the last `alarm.window_h` hours (members, and detections that are not members) against its
rate over the `alarm.baseline_days` before, scaled to one window. An alarm stands while the count is at least
`alarm.min_events` and at least `alarm.factor` times the baseline. The leader records onsets and ends every minute.

## Settings

The `similarity` block of each volcano's settings document in the events service
(`platform/internal/events/volcano_settings.go`), edited in Settings → Volcanoes (see
[../architecture/settings.md](../architecture/settings.md)). Defaults are filled on save:
- `enabled`; `stations` (default all the volcano's stations), `channel` (HHZ), `band_hz` ([2, 10]), `phase` (P),
  `pre_s` 0.5 and `post_s` 4 (window at most 30 s), `max_lag_s` (0.5), `cc_threshold` (0.8, 0.5 to 0.99),
  `min_stations` (2), `lookback_days` (30);
- `match`: `mad_multiplier` (9), `min_stations` (as above), `lag_s` (120);
- `alarm`: `window_h` (6), `baseline_days` (7), `factor` (4), `min_events` (5).

Environment, listed at the top of `similarity/cli.py`: `SIMILARITY_ADDR` (:8121), `SIMILARITY_DATABASE_URL` or
`SIMILARITY_STORE=memory`, `SIMILARITY_MIGRATE` (auto or check), `SIMILARITY_IAM_URL`, `SIMILARITY_BACKFILL_HOURS`,
`SIMILARITY_CONTINUOUS_EVERY`, `KALDERA_TOKEN`, `KALDERA_FDSN_URL`, `KALDERA_EVENTS_URL`, `LEADER_LEASE` and
`POD_NAME`, `SHUTDOWN_DRAIN_DELAY`, `LOG_FORMAT`, `LOG_LEVEL`. With `KALDERA_ENV=production` development
credentials are refused.

## Permissions

The `similarity.*` section of `contracts/authz/permissions.yaml`, all on the platform (see
[../architecture/auth.md](../architecture/auth.md)):
- `similarity.families.read` (viewer): families, waveforms, matrices, rates, templates, runs, detections, alarms;
- `similarity.families.update` (reviewer): labels and reclustering;
- `similarity.templates.update` (reviewer): templates and batch runs;
- `similarity.detections.retract` (reviewer): retracting a run's events.

The service asks IAM for every request with the caller's token (`GET /v1/me/permissions`); an IAM that does not
answer gives 503. The Similarity app declares these four and `fdsnws.streams.read`; the Picker app declares
`similarity.families.read`. As `service:similarity` it calls `events.catalogues.get`, `events.eventTypes.list`,
`events.events.create`, `events.events.get`, `events.events.update`, `fdsnws.stations.read` and
`fdsnws.streams.read` (`service.yaml`): viewer of the platform, analyst in main.

## Running it

- **Locally:** `scripts/local/demo.sh up` issues the `service:similarity` token and starts `app.py serve` when
  `SCI_PYTHON` is set; the simulator makes repeating sources. See
  [../getting-started/running.md](../getting-started/running.md). Other commands: `app.py migrate`,
  `app.py backfill --days 7 [--volcano V] [--force]`, `app.py bench --hours 24`.
- **Tests:** `cd services/similarity && pytest -q tests` (synthetic repeats with known families and template hits;
  `test_store_pg.py` needs `TEST_POSTGRES_URL`; `test_contract.py` checks the contract). `make python-check` adds
  ruff and mypy. See [../getting-started/testing.md](../getting-started/testing.md).
- **End to end:** `make e2e-similarity` (`scripts/e2e/similarity.sh`) against the demo: permissions, settings,
  families, a template, a batch run that posts without duplicating events, retraction, and the alarm board's source.
- **In the cluster:** `deploy/k8s/base/similarity`: a migration Job, then two replicas with
  `SIMILARITY_MIGRATE=check`. Secrets `similarity-database` and `similarity-service-token`.
