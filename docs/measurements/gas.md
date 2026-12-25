# Gas geochemistry

The gas service (`platform/cmd/gas`, port 8120) and the Gas app in the console (`console/apps/gas`). It covers four
things: SO2 flux from scanning DOAS and mobile traverses, MultiGAS ratios at the crater rim, fumarole sampling
campaigns with sample custody and lab results, and gas trends beside seismicity, RSAM and tilt. Gas is also a source
for the alarm board. The API is `contracts/openapi/gas.yaml`.

## What it holds

- **Instruments:** scanning DOAS (with scan geometry: plane bearing, cone angle, first and last angle, step), mobile
  DOAS and MultiGAS stations, each placed by position on a volcano.
- **Scans:** one per DOAS sweep. A scan has a column profile (angle, slant column in ppm·m) or, when imported, only
  its flux. Plume height, speed and direction come with it, along with where the speed came from.
- **Traverses:** positions and columns along a drive under the plume.
- **MultiGAS readings:** CO2/SO2, H2S/SO2 and H2O/SO2 over a window, with the SO2 peak, the fit of each ratio and
  flags.
- **Fumaroles, campaigns and samples:** a sample is taken at a fumarole during a campaign. It records its temperature
  and method, a custody chain (collected, shipped, received, analysed, discarded, notes) and lab results in mol%.
- **Thresholds:** one set per volcano. Defaults apply until someone saves the volcano's own.

## The flux

For a scan with a profile:
1. The background is the median of the lowest fifth of the columns.
2. Each column above it becomes a vertical column `VC = SC·cos(a)` at `x = H·tan(a)` across the plume.
3. The flux is `∫VC dx × v⊥`, where `v⊥` is the plume speed across the scan plane. SO2 is 2.62 × 10⁻⁶ kg/m² per
   ppm·m, and t/d = kg/s × 86.4.

The uncertainty combines the error of the speed source, a 15 % plume-height error and the column errors.

The automatic rating depends on three things: how complete the plume is within the scan, the peak column, and the
angle at which the plume crosses the scan plane. A reviewer can override the rating. A scan sent again keeps its
review.

A traverse's flux is the sum of each step's column times its signed distance across the plume direction, times the
plume speed.

The daily series is the mean of the good and fair scans of each UTC day, with traverses shown beside it.

## MultiGAS

The rating comes from the flags:
- `low_so2` when the SO2 peak is under 1 ppm;
- `low_fit` when r² is under 0.6;
- any flag set at the station.

Poor readings stay on the record but are left out of the ratio trends and the alarms.

## The alarm

Every `GAS_EVALUATE_EVERY` (30 s by default), the service evaluates each volcano:
- **SO2 flux:** the median flux of the scans rated good or fair in the flux window. It needs at least `min_good_scans`. It raises
  watch at `flux_watch_t_d` and warning at `flux_warning_t_d`.
- **CO2/SO2:** the median ratio in the ratio window against the median of the baseline days before it. It raises
  watch when the ratio reaches `co2_so2_jump` times the baseline, and warning from `co2_so2_warning` up when that is
  set. H2S/SO2 raises only watch, in the same way, when `h2s_so2_jump` is set.

`GET /v1/alarms` returns the conditions now and their history: when each began and ended, and its peak. The alarms
service polls it (`ALARMS_GAS_URL`) and raises one alarm per condition on the volcano: watch as medium, warning as
high. When the condition ends, the alarm clears there.

## Trends

`GET /v1/trends` puts on one daily axis:
- the flux;
- the ratios;
- earthquake counts by type (events service);
- RSAM of the first station that monitors the volcano (fdsnws);
- tilt (deformation service).

The service reads the outside sources as its own principal, `service:gas`. A source that is not configured or does
not answer is reported as such; the rest of the trends still come back.

Markers show activity-level changes, gas alarms and campaigns.

## Data in

- **Posted:** a writer service posts scans to `POST /v1/scans` and MultiGAS readings to `POST /v1/multigas`, up to
  1000 at a time. This needs permission `gas.readings.write` (relation `writer`, not delegable to people).
- **Import:** `POST /v1/import` accepts three kinds of CSV, separated by comma, semicolon or tab:
  - `flux`: NOVAC-style flux results;
  - `multigas`: readings;
  - `results`: lab results, matched to samples by code.

  With `dry_run` it returns a preview and the errors in each row. A file with any row in error is refused whole. The
  console also reads a traverse CSV (lon, lat, column) and posts it to `POST /v1/traverses`.
- **Sample:** for the demo only, `gas seed` writes sample instruments, scans, readings, traverses, fumaroles and
  campaigns for the registry's first volcano, all marked `origin: sample`. `GAS_SIMULATE=true` keeps generating
  sample scans and readings every minute. It is refused in production.

## Who may do what

Permissions are on the platform (the `gas.*` section of `contracts/authz/permissions.yaml`):
- viewers read everything;
- analysts review scan and reading quality;
- contributors import data and keep campaigns and samples;
- reviewers change instruments, fumaroles and thresholds.

Results can only be entered once the lab has received the sample. Changing them needs a correction note. An analysed
sample cannot be deleted.

## Running it

- **Locally:** `scripts/local/demo.sh up` does the following:
  - creates the database;
  - issues the `service:gas` token;
  - runs `gas seed`;
  - starts the service on :8120 with simulated data;
  - points the alarms service at it.
- **Tests:** `go test ./internal/gas/` runs on an in-memory store. Set `TEST_POSTGRES_URL` and `TEST_OPENFGA_URL` to
  run on Postgres and OpenFGA.
- **End to end:** `make e2e-gas` runs against the demo with real sign-ins. It covers permissions, an instrument and
  thresholds, scans that raise a gas alarm on the alarm board, review, import, and a sample's custody to results. When
  its data is removed, it checks that the board's alarm clears.
- **In the cluster:** `deploy/k8s/base/gas`. A migration Job runs first, then two replicas run with
  `GAS_MIGRATE=check`. The secrets are `gas-database` and `gas-service-token`; the token is stored in OpenBao at
  `platform/gas-service-token`. Grant `service:gas` viewer and writer on the platform and viewer on the catalogue.
