# Deformation

The Deformation app answers whether a volcano is inflating, deflating or stable, from its geodetic network: daily
GNSS positions, the velocities, trajectory fits and baselines computed from them, tilt, EDM line lengths, the event
annotations every fit respects, and Mogi source models. The console app is `console/apps/deformation`. The service is
`services/deformation` (Python: NumPy, SciPy, psycopg; PRIDE PPP-AR as an external program). Its contract is
`contracts/openapi/deformation.yaml`. It listens on :8113, and the console reaches it at `/api/deformation/`.

```
 GNSS receivers ─ hourly RINEX ─▶ data API segments ──┐
 tiltmeters ───── 1 Hz tilt-x/-y, temperature ────────┤          ┌─▶ solutions, tilt_daily, edm_measurements
 registry ─────── positions, manual EDM readings ─────┼─▶ daily  │   events, models, audit       (Postgres)
 product mirror ─ orbits, clocks, OSB, ERP, tables ───┘   jobs ──┘
                                                                  └─▶ derived products on read, cached per data
                                                                      version ─▶ HTTP API ─▶ console
```

## The daily GNSS pipeline

A pass runs at start and every `DEFORMATION_PIPELINE_EVERY` seconds (15 minutes) in one replica (a Postgres advisory
lock). For every station it looks back `DEFORMATION_BACKFILL_DAYS` (30) and solves each UTC day before today that has
no solution, and re-processes each day still on rapid products once it is more than 13 days old.

1. **RINEX.** The station's segment stream (`segments` in the network file, such as `FDSN:XX_ST01_GN_R_Y_X`) holds
   hourly RINEX 3 files. The day's files are read through the data API as `service:deformation` and joined into one
   24-hour file: the first readable header, epochs in time order, duplicates and epochs outside the day dropped,
   files with other observation types left out. Plain, gzip and Hatanaka files are read.
2. **Products.** From the mirror: final products (Wuhan combination centre `WCC0OPSFIN`, about two weeks after the
   day) when present, otherwise rapid ones (Wuhan University `WUM0MGXRAP`, a day or two after): multi-GNSS orbits,
   integer-recovery clocks, observable-specific code and phase biases (OSB), Earth rotation parameters and attitude,
   in IGS20, with the day's merged broadcast navigation and PRIDE's current leap-second and satellite tables.
   (`WUM0MGXFIN` carries pseudo-absolute phase biases that PRIDE does not fix: tested on a real day, 34 % fixed and
   45 mm phase RMS, against 97 % and 13.5 mm with the rapid set.)
3. **PRIDE PPP-AR.** `pdp3` in static mode over the 24-hour session (30 s, GPS, Galileo and BeiDou, ambiguities
   fixed), offline, in a fresh work directory with the day's products and a table directory of its own. A missing
   position file is a failure (pdp3 exits 0 even then), reported with the tail of its output.
4. **Results.** The ECEF position and its covariance (σ0² × the cofactors) become east, north and up in mm against
   the station's reference coordinates (its first solution, kept in `station_reference`), with the sigmas from the
   rotated covariance. Each day stores the product tier, the fix rate (narrow-lane fixed over all ambiguities), the
   phase residual RMS, the satellites and epochs used, the engine version, the products' labels and source, and the
   ANTEX applied.
5. **Final over rapid.** A final solution replaces a rapid one; a rapid one never replaces a final one. A rapid day
   still without final products after 60 days keeps its rapid solution.
6. **Failures** (no RINEX, no products yet, PRIDE failing) are recorded per station and day in `gnss_jobs` and retried
   with a growing delay (2 hours doubling to a day), so a missing day does not cost a PRIDE run every pass.

### Simulation

The demo has no real GNSS data (its RINEX files are header-only stubs), so it runs with `DEFORMATION_SOURCE=simulation`
(or `source` per station in the network file): deterministic synthetic daily solutions with the physics of the app's
former preview: a Mogi source 2.6 km below the summit that deflated slowly, rested and has been inflating for about
140 days; plate motion with common-mode noise; seasonal terms; white noise and outliers; gaps; a regional earthquake
and an antenna change (with the annotations that explain them); rapid solutions for the last 13 days, re-processed as
final ones later. Tiltmeters get synthetic daily means with a temperature effect, and EDM lines their campaigns. The
history is anchored at the first day the service ran (kept in the database), so it does not move. Every simulated
solution says so: `processing.engine` is `simulation` and `processing.simulated` is true, and the app shows it.

## Tilt

A pass takes each tiltmeter's daily means of its X and Y channels (and the temperature channel, when the network
file names one) from the data API's CSV export, for days with at least half their samples (a partial day's mean is
biased by the daily temperature cycle). From the daily means the service:

- fits the temperature coefficient on the whole record, after a 31-day running median is taken out of the tilt and the
  temperature (so slow deformation does not leak into it), and removes it;
- removes the instrument offsets: the first week's level, and the jump at each step event at the station;
- resolves east and north from the X-axis azimuth, and radial (positive down away from the summit) and tangential;
- fits the radial rate over the window.

`app.py tilt-day --station ST01 --day 2026-12-03` prints one day's means from the data API without storing them.

## EDM

Lines are configuration: a benchmark (a registry site, usually an observation post) and a reflector. Recording checks
the rules in the contract (within 0.5 m of the last length, one per minute, not in the future). Field readings recorded in
the registry as manual observations (from the line's benchmark site to its reflector site, a parameter matching
`edm`, `slope distance` or `jarak`, in `m`) are taken in each pass as measurements with `source: registry`; deleting
one keeps it deleted.

## Derived products

Computed on read and cached per data version: every change to solutions, tilt, measurements, events or models bumps
the version in the same transaction, so every derived product changes at once, across replicas.

- **Reference.** A station code differences the two stations' daily positions on common days and combines their
  sigmas; `IGS20` returns the global frame.
- **Outliers.** More than five scaled MADs from a ±7-day running median in any component. They stay in the series,
  flagged, and are left out of every fit.
- **Trajectory.** Weighted least squares per component: offset, rate, annual and semi-annual terms (only over 0.9
  years or more) and a Heaviside step at each step event that concerns the station or the reference and has data on
  both sides. A rate's sigma is the formal one scaled by √χ²ᵣ (when above 1) and by 3 for coloured noise. Removal
  takes the chosen parts out, keeping the first epoch's level.
- **Velocities** need 30 days spanned and 18 epochs; radial and tangential are about the summit.
- **Baselines** use the global-frame positions (the stations' reference coordinates when solved with PRIDE, the
  network file's positions otherwise), the sigma projected on the baseline, and a fit without seasonal terms with
  steps at events at either station.
- **Summary.** The inverse-variance mean of the monitoring stations' radial velocities; inflating above twice its
  sigma and 3 mm/yr, deflating below minus both, unknown with fewer than three stations; the same for the previous
  window, the fastest uplift, baseline, tilt and EDM line, station freshness and what changed.
- **Mogi models.** A 49 × 49 × 31 grid over ±6 km and the depth range, the volume change solved by weighted least
  squares at each node (vectorised), a finer grid around the best node, then bounded nonlinear least squares (SciPy);
  sigmas from the Jacobian's covariance scaled by χ²ᵣ. Runs are stored whole; only the title and notes change.

## Who may do what

Every route checks its permission from the permission table (`deformation.*`) on the platform. The service holds no
signing key: it asks IAM (`GET /v1/me/permissions`) with the caller's own token, so IAM verifies the token, narrows an
app token to what the app declared, and asks OpenFGA. Answers are cached for 10 seconds per token and permission. No
token, or one IAM rejects, is 401; a refusal is 403; an IAM that does not answer is 503 (fail closed), and readiness
reports it. The caller recorded in `created_by` and `recorded_by` is the token's person. Every change writes an audit
record with the resource's full name.

The service reads as its own principal, `service:deformation`, a viewer and precise-location reader of the platform
(station positions come from the registry, and restricted sites are redacted otherwise): the registry (positions,
manual readings) and the data API (segments, tilt channels). Locally its token is in
`deploy/local/config/tokens.json`; in the cluster it is an IAM service token in OpenBao
(`platform/deformation-service-token`). Its grants are standard in every environment: `iam authz bootstrap` writes
them with the model (in the cluster, the `openfga-bootstrap` Job).

## Storage

PostgreSQL, like the platform's other stateful services: the database `deformation`, migrations in
`services/deformation/deformation/migrations` with the platform's rules (numbered, checksummed, forward only, one
migrator under an advisory lock, one transaction each with lock and statement timeouts, lint). `app.py migrate`
applies them; in the cluster the `deformation-migrate` Job runs first and the Deployment checks
(`DEFORMATION_MIGRATE=check`).

## PRIDE PPP-AR

PRIDE PPP-AR 3.2.13 (Wuhan University, GPL-3.0), pinned to commit `12352d9821aaf307f74dc131a2f2b62eeb9b4754` with the
tarball's SHA-256 checked. It runs as separate programs; its licence and source reference are in the image at
`/usr/share/licenses/pride-pppar/`.

- **Image:** `deploy/images/deformation.Dockerfile` builds it in a first stage (gfortran) into `/opt/pride/{bin,table}`
  and sets `DEFORMATION_PRIDE_BIN` and `DEFORMATION_PRIDE_TABLES`. `PRIDE_MIRROR` builds from a local copy of the
  tarball.
- **Locally:** `scripts/tools/build-pride.sh` builds the same pin into `bin/pride-pppar` (macOS: `brew install gcc`).
  `scripts/tools/pride-sample.sh` fetches one real day (IGS station JOG2, 2026-10-14) with its products into
  `.state/pride-sample/`; the real-day test then runs PRIDE on it:

  ```sh
  DEFORMATION_PRIDE_BIN=$PWD/bin/pride-pppar/bin DEFORMATION_PRIDE_TABLES=$PWD/bin/pride-pppar/table \
    DEFORMATION_PRIDE_SAMPLE=$PWD/.state/pride-sample "$SCI_PYTHON" -m pytest services/deformation/tests/test_pride.py -k real
  ```

  With rapid products it fixed 96.8 % of the ambiguities with a 13.5 mm phase RMS, from 87 satellites and 2880
  epochs, in about 2.5 minutes.
- **ANTEX:** the clock product names the ANTEX it was made with; the service links that file from
  `DEFORMATION_ANTEX_DIR`, or the nearest-numbered IGS ANTEX when that exact one was never published.

## Product mirror

The service reads products only from `DEFORMATION_PRODUCTS_URL` (`file://` on a volume, or http(s)/ftp), with
`DEFORMATION_PRODUCTS_FINAL_URL` when final products are served from elsewhere, and caches them decompressed in
`DEFORMATION_PRODUCTS_CACHE`. A mirror keeps the archives' relative paths:

| Kind | Path |
|---|---|
| Rapid products | `whu/phasebias/{yyyy}/orbit/WUM0MGXRAP_{yyyy}{ddd}0000_01D_05M_ORB.SP3.gz`, `…_01D_01D_ERP.ERP.gz`, `…_01D_30S_ATT.OBX.gz`; `…/clock/…_01D_30S_CLK.CLK.gz`; `…/bias/…_01D_01D_OSB.BIA.gz` |
| Final products | `wcc/{gpsweek}/WCC0OPSFIN_{yyyy}{ddd}0000_…` with the same five suffixes |
| Navigation | `gps/data/daily/{yyyy}/{ddd}/{yy}p/BRDC00IGS_R_{yyyy}{ddd}0000_01D_MN.rnx.gz` |
| Tables | `whu/phasebias/table/leap.sec`, `whu/phasebias/table/sat_parameters` (current copies; required for recent days) |
| ANTEX | `antex/igs20.atx` |

`app.py mirror --days 30` fills a mirror directory (`DEFORMATION_MIRROR_DIR`) from the archives
(`DEFORMATION_UPSTREAM_RAPID_URL`, default `ftp://igs.gnsswhu.cn/pub`; `DEFORMATION_UPSTREAM_FINAL_URL`, default
`ftps://bdspride.com`; `DEFORMATION_UPSTREAM_ANTEX_URL`, default `https://files.igs.org/pub/station/general`). It keeps
files it has (products never change once published) and refreshes the tables. In the cluster the
`deformation-products` CronJob runs it every four hours onto the `deformation-products` volume, which the service
mounts read-only; it is the only workload with internet egress (FTP with passive ports, FTPS, HTTPS). An observatory
without internet syncs the same paths onto the volume another way.

Two cautions. Wuhan's FTP server is slow (a few KB/s per connection), so the first sync takes long. The final
products' host (`bdspride.com`, FTPS) is not reachable from Python's standard library and its TLS certificate did not
verify when this was built: until it is mirrored by other means, days stay on rapid products (they are still
complete solutions, flagged `rapid`).

## Configuration

Each volcano's network is a settings document in the service's database (scope: the volcano id), changed through
`/v1/settings` (`deformation.settings.read`, `deformation.settings.update` for reviewers), with versions, rollback and
export/import; a change applies within seconds. A document names the reference station, the GNSS stations (code,
registry `site_id`, role, receiver, antenna, `segments` stream, optional `source`), the tiltmeters (station, X-axis
azimuth, channels) and the EDM lines (benchmark and reflector). Positions of registry sites and the volcano come from
the registry; a document gives `lon`/`lat` only for what the registry does not know (a far reference station, a
reflector). Station codes and EDM line ids are unique across volcanoes. On first start an export file seeds the
database (`DEFORMATION_SEED`; locally `deploy/local/config/deformation.json`, in the cluster the `deformation-seed`
ConfigMap). The API takes `?volcano=` (default: the first volcano). Every other setting is an environment variable,
listed in `services/deformation/deformation/cli.py`.

## Operating it

- **Health.** `/healthz` (process) and `/readyz` (database and IAM, 503 while stopping). Logs are JSON with
  `LOG_FORMAT=json`; each request logs its id, path, status and duration; each pass logs what it solved, re-processed
  and failed, and every failed day its reason.
- **A day again.** Delete its row from `solutions` (and `gnss_jobs`); the next pass solves it with the best products.
  `app.py pipeline` runs one pass by hand.
- **A new station.** Add it to the network file (with its registry site and segment stream). Its first solution sets
  its reference coordinates.
- **Locally.** `scripts/local/demo.sh up` starts it when `SCI_PYTHON` has NumPy, SciPy and psycopg, with the simulated
  network. `make e2e-deformation` checks it through the console's proxy with real sign-ins.
- **Tests.** `services/deformation/tests`: the science against known answers (a Mogi source recovered from synthetic
  velocities, a trajectory's rate and offset), every endpoint and rule over HTTP as a viewer, an analyst and a
  reviewer, the pipeline (rapid then final, back-off, the PRIDE path with fakes, tilt, registry readings, the mirror),
  the Postgres store and migrations (`TEST_POSTGRES_URL`), and PRIDE's parsers and engine.
