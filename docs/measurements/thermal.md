# Thermal

The thermal service (`services/thermal`, Python, port 8125) and the Thermal app in the console
(`console/apps/thermal`). It covers temperatures in regions of interest on thermal camera stills,
satellite hotspots (FIRMS MODIS and VIIRS) with their volcanic radiative power, and imported InSAR products, which the
console shows in the Deformation app. Thermal is
also a source for the alarm board. The API is `contracts/openapi/thermal.yaml`.

## Inputs and outputs

- **Camera stills:** cameras are the platform's image streams that are thermal (a sensor named thermal, or a channel
  ending in T) or that have a camera document here. The collector reads new frames through the data API as
  `service:thermal`, every `THERMAL_POLL_EVERY` seconds (30). On first sight of a camera it goes back
  `THERMAL_BACKFILL_HOURS` (6). Every frame it looks at is recorded, so no frame is processed twice.
- **Registry:** each camera's volcano (the site of its station) and each volcano's summit.
- **Hotspots:** a FIRMS CSV uploaded by a person (`POST /v1/hotspots/import`, or `app.py import-hotspots` from a
  shell). There is also an optional online fetcher (`THERMAL_FIRMS_FETCH=on`), off by default because sites are
  air-gapped.
- **InSAR:** a GeoTIFF or a ZIP of GeoTIFFs on a WGS 84 grid, for example LiCSAR interferograms or LiCSBAS epochs
  (`POST /v1/insar/import`, or `app.py import-insar`). Each file's name gives its date or its two dates.
- **Postgres** (`THERMAL_DATABASE_URL`): `settings`, `frames`, `roi_samples`, `hotspots`, `hotspot_imports`,
  `insar_datasets`, `insar_epochs` and `alarm_history`.
- **Object storage** (bucket `thermal`): original InSAR rasters and a reduced grid (at most 256 cells on the long
  side), which the console draws and profiles read from.
- **Readers:** the alarms service polls `GET /v1/alarms` (`ALARMS_THERMAL_URL`). The twin reads the overview
  (`TWIN_THERMAL_URL`, see [twin.md](../analysis/twin.md)).

## Camera temperatures

Radiometric frames give a value per pixel: 16-bit PGM or TIFF counts scaled by the camera's `scale` and `offset`
(0.01 K per count by default), or a float TIFF already in °C. Palette frames (JPEG) are mapped back through the
camera's palette (`ironbow`, `white_hot`, `black_hot`). The temperature span comes from the frame's JPEG comment
(`kal-thermal palette=ironbow min=12.5 max=420`) or from the camera's `span_c`. A 3 × 3 median is applied first.

Each region of interest is a polygon in fractions of the image. Per frame it records the max, mean and 95th
percentile. The whole image is the region `frame`. A sample is anomalous when the region's chosen metric is
`anomaly_z` robust deviations above the median of the previous `baseline_h` hours, once the baseline holds
`min_baseline` samples. The deviation is the scaled MAD, at least 0.5 °C.

## Hotspots

A FIRMS record belongs to the nearest volcano whose `radius_km` holds it and whose `min_confidence` it passes. The VRP
of an overpass is the sum of its pixels' fire radiative power. The radiated energy is the trapezoid integral of the
daily peak VRP. Imports are deduplicated.

## Alarms

`GET /v1/alarms` returns the conditions standing now:
- `roi_threshold` (warning): a region's latest fresh sample at or above its `threshold_c`;
- `roi_anomaly` (watch): a region's latest fresh sample is anomalous;
- `hotspot` (watch, or warning at `warning_vrp_mw`): hotspots near the volcano acquired within `new_within_h` hours.

A sample is fresh for `stale_after_min`. The leader records onsets and ends in `alarm_history`. The alarms service
raises watch as medium and warning as high (see [alarms.md](../duty/alarms.md)).

## Settings

The settings are versioned documents in the service's own database, with who, when and why for each change:
- **Volcano** (scope: the volcano id): `hotspots` (`radius_km` 10, `min_confidence` nominal,
  `alarm.enabled`, `alarm.new_within_h` 24, `alarm.warning_vrp_mw` 50) and `cameras` defaults (`baseline_h` 72,
  `anomaly_z` 4, `min_baseline` 12, `stale_after_min` 60).
- **Camera** (scope: the stream id): `enabled`, `volcano`, `label`, `input` (auto, radiometric or palette),
  `palette`, `span_c`, `scale`, `offset`, its own `baseline_h` and `anomaly_z`, and its `rois` (id, label, kind,
  polygon, metric, `threshold_c`).

Volcano settings are edited on the Thermal app's Settings page. Regions are drawn on the camera page. On first start
`THERMAL_SEED` (`deploy/local/config/thermal.json`) seeds them. See [../architecture/settings.md](../architecture/settings.md).

Other environment variables are listed at the top of `services/thermal/thermal/cli.py`: `THERMAL_ADDR`,
`THERMAL_STORE=memory`, `THERMAL_MIGRATE`, `THERMAL_IAM_URL`, `THERMAL_MAX_UPLOAD_MB` (512), `THERMAL_OBJECTS=memory`
or the `S3_*` variables, the `THERMAL_FIRMS_*` fetcher settings, `KALDERA_TOKEN`, `KALDERA_DATA_URL`,
`KALDERA_REGISTRY_URL`, `LEADER_LEASE` and `POD_NAME`. Only the leader processes frames, records alarms and
fetches. Every replica serves the API.

## Permissions

These are in the `thermal.*` section of `contracts/authz/permissions.yaml`, all on the platform (see
[../architecture/auth.md](../architecture/auth.md)):
- `thermal.data.read` (viewer): everything readable;
- `thermal.cameras.update` (analyst): camera settings and regions;
- `thermal.hotspots.import` and `thermal.insar.import` (contributor): imports, and deleting an InSAR dataset;
- `thermal.settings.update` (reviewer): volcano settings.

The service asks IAM for each request (`THERMAL_IAM_URL`). The Thermal app declares these five permissions and
`registry.network.read`. The service itself needs `registry.network.read` and `dataapi.segments.read` as
`service:thermal`.

## Running it

- **Locally:** `scripts/local/demo.sh up` starts it with the demo's thermal camera, settings from
  `deploy/local/config/thermal.json` and rasters in the local S3 bucket `thermal`. `python app.py samples --lon
  --lat --out` writes a synthetic `hotspots.csv` and `insar.zip`.
- **Tests:** `cd services/thermal && pytest -q tests` (`make python-check` also runs ruff and mypy). `test_store_pg.py`
  needs `TEST_POSTGRES_URL`. See [../getting-started/testing.md](../getting-started/testing.md).
- **End to end:** `make e2e-thermal` (`scripts/e2e/thermal.sh`) runs against the demo. It draws a region that raises
  an alarm on the board and clears it, imports FIRMS and InSAR samples, and changes a volcano's settings.
  `make e2e-twin-thermal` checks the twin's thermal part against the service.
- **In the cluster:** `deploy/k8s/base/thermal`, with a migration Job and leader election.
