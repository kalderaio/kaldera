# Infrasound and dome tracking

The infrasound service (`services/infrasound`, Python, port 8126) does two jobs. It processes infrasound arrays into
back-azimuth, apparent velocity and detections of explosions and degassing from the vent. It also tracks the dome and
rockfalls on fixed camera stills. The Infrasound app (`console/apps/infrasound`) shows the arrays. The Cameras app
(`console/apps/cameras`) shows the dome and rockfall part. Infrasound is a source for the catalogue and the alarm board.
The API is `contracts/openapi/infrasound.yaml`.

## Inputs and outputs

- **Samples:** each array's channels through FDSN dataselect, and element positions from FDSN station metadata, read
  as `service:infrasound`. With `INFRASOUND_SOURCE=simulation`, the service instead simulates the configured arrays:
  explosions and degassing from the vent, and the odd coherent signal from elsewhere. Simulated detections are flagged
  as simulated.
- **Stills:** the platform's image streams through the data API.
- **Registry:** the vent is the volcano's position unless the settings place it.
- **Events service:** the volcano list (volcano settings), seismic events for linking rockfalls, and the seismic rockfall count shown beside the camera count.
- **Postgres** (`INFRASOUND_DATABASE_URL`): `array_settings`, `windows`, `detections`, `cursors`, `cameras`,
  `profiles` and `camera_detections`. Windows are purged after `INFRASOUND_RETENTION_DAYS` (30). Detections and series
  are kept.
- **Catalogue:** explosions go to the `main` catalogue as `AUTO`, automatic, preliminary events (method
  `infrasound-array-v1`, no picks). They are posted with the SDK's `post_automatic`, which merges them into an
  overlapping automatic event from another detector. When an analyst has made or confirmed an overlapping event, that
  event is left alone and the detection only records it. See [seismic.md](../seismology/seismic.md).
- **Alarms:** the alarms service polls `GET /v1/alarms` (`ALARMS_INFRASOUND_URL`).

## Array processing

Each array is processed from its cursor up to real time less `lag_s` (120 s), in sliding windows of `window_s` (30 s)
every `step_s` (10 s), band-passed to `band_hz` (0.5–5 Hz). In each window, the service cross-correlates every pair of
elements to get the delays. It then fits the slowness vector by least squares, in the manner of PMCC. This gives the
back-azimuth, the apparent velocity, the mean pair correlation and the delay residual.

A window counts when all of these hold:
- the correlation is at least `min_correlation` (0.6);
- the velocity is within `velocity_m_s` (280–450 m/s);
- the back-azimuth is within `baz_tolerance_deg` (10°) of the vent;
- the residual is under `max_residual_s`.

Consecutive counting windows form one arrival:
- An **explosion** is short (at most `explosion_max_s`, 30 s) and has a reduced pressure of at least
  `explosion_min_reduced_pa` (1 Pa).
- **Degassing** is sustained (at least `degassing_min_s`, 120 s).

Pressure is reduced to 1 km from the vent by spherical spreading, so arrays at different distances compare. When the
array names a seismic channel, each detection also carries its acoustic-seismic ratio.

## Alarms

For each volcano, an alarm stands while an explosion was detected in the last `window_min` minutes (30) with a reduced
pressure of at least `watch_reduced_pa` (5 Pa). It becomes a warning at `warning_reduced_pa` (50 Pa). The alarms
service raises watch as medium and warning as high (see [alarms.md](../duty/alarms.md)).

## Dome and rockfall

Each configured camera's new stills are processed every `INFRASOUND_CAMERAS_EVERY` seconds (60):
- **Rockfall:** the change between consecutive frames inside a region, after removing the overall brightness change,
  kept only in blobs.
- **Incandescence:** pixels above a glow level in a region. Glow is brightness on a thermal camera and red over blue
  on a visible one.
- **Dome profile:** every `profile_every_min`, along a user-drawn baseline. Sky and rock are split by an Otsu
  threshold. The pixel scale comes from `distance_m` and `hfov_deg`. The volume is a solid of revolution, so its
  changes matter, not its value.

Rockfall detections are linked to the nearest seismic event within the camera's `link_window_s`.

## Settings

- **Arrays:** one versioned document per volcano (kind `infrasound.arrays`, scope: the volcano id) in
  `array_settings`. It has `vent`, `arrays` (id, name, channel, elements by `NET.STA` with optional coordinates, and
  an optional `seismic` channel), `processing`, `detection` and `alarm`. You edit it on the Infrasound app's Settings
  page through `/v1/settings`, which supports versions, 409 on a stale write, rollback and export/import. See
  [../architecture/settings.md](../architecture/settings.md).
- **Cameras:** per camera (`PUT /v1/cameras/{sid}`): `volcano`, `kind` (visible or thermal), `baseline`, `sky`,
  `distance_m`, `hfov_deg`, `rois`, `levels` (`change`, `min_changed`, `glow`, `min_hot_px`), `profile_every_min` and
  `link_window_s`. You edit them in the Cameras app.
- **Seed:** `INFRASOUND_SEED` is an export of the arrays and `cameras`, written on first start when there are none
  (locally `deploy/local/config/infrasound.json`). `app.py seed` does the same without serving.

Other environment variables are listed at the top of `services/infrasound/infrasound/cli.py`: `INFRASOUND_ADDR`,
`INFRASOUND_STORE=memory`, `INFRASOUND_MIGRATE`, `INFRASOUND_IAM_URL`, `INFRASOUND_EVERY` (30 s between array
passes), `KALDERA_TOKEN` and the `KALDERA_*_URL` platform addresses, `LEADER_LEASE` and `POD_NAME`. Only the
leader processes.

## Permissions

These are in the `infrasound.*` section of `contracts/authz/permissions.yaml`, all on the platform (see
[../architecture/auth.md](../architecture/auth.md)):
- `infrasound.arrays.read` (viewer): arrays, windows, detections and alarms;
- `infrasound.dome.read` (viewer): cameras, profiles, camera detections and counts;
- `infrasound.cameras.update` (reviewer): camera settings;
- `infrasound.settings.read` and `infrasound.settings.update` (viewer and reviewer): the array documents.

The Infrasound app declares the arrays and settings permissions. The Cameras app declares `infrasound.dome.read` and
`infrasound.cameras.update`. `service:infrasound` is a viewer of the platform and an analyst in `main`, so it can post
events.

## Running it

- **Locally:** `scripts/local/demo.sh up` starts it on :8126 when `SCI_PYTHON` has PIL and psycopg. It runs with
  `INFRASOUND_SOURCE=simulation` and the camera simulator's stills, seeded from `deploy/local/config/infrasound.json`.
- **Tests:** `cd services/infrasound && pytest -q tests` (`make python-check` also runs ruff and mypy). The tests use
  synthetic arrays (`tests/synth.py`). `test_store_pg.py` needs `TEST_POSTGRES_URL`. See
  [../getting-started/testing.md](../getting-started/testing.md).
- **End to end:** `make e2e-infrasound` (`scripts/e2e/infrasound.sh`) runs against the demo. It covers permissions,
  versioned settings, the PMCC series, explosions reported to the catalogue, the alarm board's infrasound source, and
  dome profiles and rockfall counts. It undoes its settings changes.
- **In the cluster:** `deploy/k8s/base/infrasound`.
