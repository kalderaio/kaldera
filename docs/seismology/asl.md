# Amplitude source location

The ASL service (`services/asl`, Python with NumPy and SciPy, port 8122) locates sources without clear onsets
(rockfalls, pyroclastic density currents, lahars, tremor) from the decay of amplitude across stations, and computes
reduced displacement (DR) per station and minute. Its console views are Seismic sources and Site factors in the Amplitude & spectra
app (`console/apps/rsam`, `src/asl`). The API is `contracts/openapi/asl.yaml`; the console reaches it at `/api/asl/`.

## Inputs and outputs

- **Waveforms and stations:** FDSN dataselect and station with full responses, as `service:asl`, on the volcano's
  ASL stations.
- **Terrain:** the twin's volcano scene (`ASL_TWIN_URL`) gives node heights from its elevation model. Without it the
  grid is a cone through the summit and the stations. See [twin.md](../analysis/twin.md).
- **Events:** a calibration reads the chosen located events from the events service.
- **Derived streams:** DR is published with stream append as `<NET>.<STA>.DR.UXB` (body waves) and `DR.UXS` (surface
  waves), in units of 0.01 cm², only for stations whose DR streams are in the stream registry (re-read every ten
  minutes).
- **Postgres** (`ASL_DATABASE_URL`): `locations` (one per window, with misfit and ellipse), `dr`, `calibrations` and
  `audit`.
- **Readers:** the alarms service polls `GET /v1/alarms` (`ALARMS_ASL_URL`) and raises a high alarm per volcano. See
  [alarms.md](../duty/alarms.md).

## Location

The leader computes every active volcano's windows (`window_s`, every `step_s`), `lag_s` after they end, resuming
from `ASL_STATE`. For each station the channel is corrected to velocity, band-passed (`band_hz`) and integrated to
displacement. A window's amplitude is its RMS, kept only when 90 % of the window has data.

The grid is centred on `location.summit`, `grid.half_width_km` either side at `grid.spacing_m`, in the local frame
the twin and the deformation service use. The model at node g for station i is

`A_i = A0 · S_i · exp(-B r) / r^n`, with `B = π f / (Q β)`,

where `S_i` is the station's site factor, r the slant distance, n 0.5 for surface waves or 1 for body waves (`wave`),
`Q` the quality factor, `β` the wave speed (`speed_km_s`) and f the band's centre. In log amplitude, A0 at each node
is the mean of the station residuals and the misfit their sum of squares. A station without an amplitude in a window
is left out of it; a window needs `min_stations`. The 1-sigma ellipse comes from the misfit surface, each node
weighted by `exp(-(SSR - SSR_min) / (2σ²))`.

## Reduced displacement

DR is in its RMS form, in cm²: `DR_b = A_rms · r` for body waves and `DR_s = A_rms · sqrt(r λ)`, `λ = β / f`, for
surface waves. The distance is to that minute's located source when it was inside the grid, else to the summit. The
API gives each station's DR and the network median.

**Alarm.** When `dr.alarm_cm2` is above 0, the network median DR (in the form `wave` names) is taken for each of
the last `dr.alarm_minutes` minutes; the alarm stands while their median is at or above the threshold.

## Site factor calibration

A reviewer chooses 2 to 200 located events and queues a calibration. For each event the coda window starts
`lapse_factor` (2) times the S travel time to the farthest station after the origin, at least `min_lapse_s` (10),
and lasts `window_s` (5). Its RMS velocity in the ASL band gives `log A_ij = c_j + s_i`, solved by least squares
with the stations' mean s at zero, so the factors have a geometric mean of 1. Any replica runs queued calibrations.

The reviewer accepts or rejects a finished calibration. The service records the decision; on accept the console
writes the factors into the volcano's `asl.site_factors` through the events service's settings API, as a new
version with a note naming the calibration. Calibrations stay as a record.

## Settings

The `asl` block of each volcano's settings document in the events service
(`platform/internal/events/volcano_settings.go`), edited in Settings → Volcanoes (see
[../architecture/settings.md](../architecture/settings.md)). Defaults are filled on save:
- `enabled`; `stations` (default all the volcano's), `channel` (HHZ), `band_hz` ([5, 10]), `window_s` and
  `step_s` (60, 10 to 600), `lag_s` (120);
- `wave` (surface or body), `q` (50, 5 to 2000), `speed_km_s` (1.5, 0.1 to 6), `min_stations` (4, at least 3);
- `site_factors` (per station, 0.05 to 20; default 1);
- `grid`: `half_width_km` (6), `spacing_m` (120), 3 to 401 nodes per side;
- `dr`: `enabled` (true), `alarm_cm2` (0, no alarm), `alarm_minutes` (10).

ASL or DR needs `location.summit` in the volcano's settings.

Environment, listed at the top of `asl/cli.py`: `ASL_ADDR` (:8122), `ASL_DATABASE_URL` or `ASL_STORE=memory`,
`ASL_MIGRATE` (auto or check), `ASL_IAM_URL`, `ASL_TWIN_URL`, `ASL_STATE` (`.state/asl.json`), `KALDERA_TOKEN`,
`KALDERA_FDSN_URL`, `KALDERA_EVENTS_URL`, `KALDERA_INGEST_URL`, `KALDERA_PRODUCER`, `LEADER_LEASE` and
`POD_NAME`, `SHUTDOWN_DRAIN_DELAY`, `LOG_FORMAT`, `LOG_LEVEL`. With `KALDERA_ENV=production` development
credentials are refused.

## Permissions

The `asl.*` section of `contracts/authz/permissions.yaml`, on the platform (see
[../architecture/auth.md](../architecture/auth.md)):
- `asl.sources.read` (viewer): volcanoes, grid, track, misfit surface, DR, calibrations, alarms;
- `asl.calibrations.run` (reviewer): queue and review calibrations.

The service asks IAM for every request (`ASL_IAM_URL`). The Amplitude & spectra app declares both, and `events.settings.update` to
write accepted site factors. As `service:asl` it calls `events.events.get`, `fdsnws.stations.read`,
`fdsnws.streams.read`, `ingest.streams.append` and `twin.volcanoes.read` (`service.yaml`).

## Running it

- **Locally:** `scripts/local/demo.sh up` issues the `service:asl` token and starts `app.py serve` when `SCI_PYTHON` is
  set, with the twin for terrain. See [../getting-started/running.md](../getting-started/running.md). Other commands:
  `app.py migrate`, `app.py once --volcano V --start T0 --end T1`, `app.py bench` (an hour of 1-minute windows on a
  100×100 grid).
- **Tests:** `cd services/asl && pytest -q tests`: synthetic sources with known positions, DR against a hand
  calculation, coda normalisation; `test_store_pg.py` needs `TEST_POSTGRES_URL`; `test_contract.py` checks the
  contract. `make python-check` adds ruff and mypy. See [../getting-started/testing.md](../getting-started/testing.md).
- **End to end:** `make e2e-asl` (`scripts/e2e/asl.sh`) against the demo: permissions, the track, DR and its derived
  streams in FDSN, the rules, and a calibration run and rejected.
- **In the cluster:** `deploy/k8s/base/asl`: a migration Job, then two replicas with `ASL_MIGRATE=check` and leader
  election. Secrets `asl-database` and `asl-service-token`.
