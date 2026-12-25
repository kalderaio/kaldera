# Forecasting

The forecast service (`services/forecast`, Python, port 8124) and the Forecast app in the console
(`console/apps/forecast`). The service provides two tools: failure forecasts by the inverse-rate method, and dv/v from
ambient-noise correlations. The app adds multi-parameter alarm criteria, which belong to the alarms service. Results
are decision support, never a prediction to act on alone. The API is `contracts/openapi/forecast.yaml`.

## Inputs and outputs

- **Events service:** hourly event counts (`/v1/seismicity`) and the volcanoes' settings, which include the `noise`
  block.
- **fdsnws:** RSAM (`RS.UXZ`) and reduced displacement (`DR.UXS`, stored in 0.01 cm²) per station, and day-long
  waveforms of the noise stations through FDSN dataselect.
- **Deformation service:** tilt (`/v1/tilt/series`, `FORECAST_DEFORMATION_URL`). See [deformation.md](../measurements/deformation.md).
- **Postgres** (`FORECAST_DATABASE_URL`):
  - `fits`: stored failure forecasts;
  - `ccfs`: daily correlation functions, float16 and compressed, a few kilobytes per pair and day;
  - `dvv`: the dv/v series per pair;
  - `recompute`: requests to correlate a volcano's days again.
- **Alarms:** the alarms service reads `GET /v1/dvv/pairs` and `GET /v1/dvv/series` (`ALARMS_FORECAST_URL`). dv/v is
  one input of the multi-parameter criteria (see [alarms.md](../duty/alarms.md)).

The service reads all of these as its own principal, `service:forecast`.

## Failure forecasts

A precursor accelerating towards failure follows rate = k (tf − t)^(−p) (Voight; Kilburn). The input is one of:
- `event_rate` (events/h);
- `rsam` or `dr` for a station;
- `tilt_rate` (µrad/day), the daily rate of radial tilt.

The series is binned, then fitted by one or both methods:
- **linear:** least squares of 1/rate on time. tf is where the line reaches zero. Its 95 % interval comes from the
  regression's covariance.
- **mle:** maximum likelihood with p fitted (0.5 to 2) or fixed. Event counts are treated as Poisson, and amplitudes
  as lognormal scatter about the law. The 95 % interval is where the profile log-likelihood is within 1.92 of its
  best.

A hindcast refits on the data up to earlier cut times. It compares those forecasts with the final one, or with an
observed failure time when one is given. `POST /v1/ffm/preview` computes without storing. `POST /v1/ffm/fits` stores
the fit with its inputs, parameters and result.

## dv/v

The noise job runs every `FORECAST_NOISE_EVERY` seconds (900; 0 turns it off), on the leader only. For each volcano
with noise enabled, it does three things:
1. It correlates each complete day of the lookback window that a pair lacks, at most `FORECAST_NOISE_DAYS` (7) per
   pass. A pair `NET.A-NET.B` is cross-correlated. A single station `NET.A` is autocorrelated.
2. It prepares each day the same way: detrend, band-pass, decimate, clip at 3 RMS, one-bit and whiten. The day is cut
   into 30-minute windows, and their correlations are stacked within ±`max_lag_s`.
3. It measures the pair's dv/v again by stretching (Sens-Schönfelder and Wegler), with the error after Weaver et al.
   The reference is the stack of the first `reference_days` stored days, or of all of them. It is stretched against a
   `stack_days` moving stack in the `coda_s` window, up to `max_stretch`.

A day still missing data two days after it ended is stored empty, so it is not read again. Changing the channel, band
or lag changes the settings' signature, and the days are made again. `POST /v1/dvv/recompute` asks for a volcano's
days to be made again from a date.

## Settings

The dv/v settings are the `noise` block of each volcano's settings in the events service
(`platform/internal/events/volcano_noise.go`). The events service validates them and fills the defaults. You edit them
in Settings → Volcanoes. The fields are:
- `enabled`;
- `pairs` (among the volcano's stations);
- `channel` (HHZ);
- `band_hz` ([0.5, 2]);
- `max_lag_s` (30);
- `coda_s` ([5, 25]);
- `stack_days` (5);
- `reference_days` (0: every day);
- `max_stretch` (0.02);
- `lookback_days` (30).

The service follows changes through the SDK's `VolcanoSettings`. See [../architecture/settings.md](../architecture/settings.md).

Environment variables are listed at the top of `services/forecast/forecast/cli.py`: `FORECAST_ADDR`,
`FORECAST_DATABASE_URL` or `FORECAST_STORE=memory`, `FORECAST_MIGRATE`, `FORECAST_IAM_URL`,
`FORECAST_DEFORMATION_URL`, `FORECAST_NOISE_EVERY`, `FORECAST_NOISE_DAYS`, `KALDERA_TOKEN`, `KALDERA_FDSN_URL`,
`KALDERA_EVENTS_URL`, `LEADER_LEASE` and `POD_NAME`.

## Permissions

These are in the `forecast.*` section of `contracts/authz/permissions.yaml`, all on the platform (see
[../architecture/auth.md](../architecture/auth.md)):
- `forecast.data.read` (viewer): volcanoes, inputs, previews, fits and dv/v;
- `forecast.fits.update` (reviewer): storing and deleting fits;
- `forecast.settings.update` (reviewer): recompute requests.

The service asks IAM for each request (`FORECAST_IAM_URL`). The Forecast app declares these three permissions, plus
`alarms.alarms.read` and `alarms.settings.update` for the criteria page, and `events.catalogues.get` and
`deformation.solutions.read`. `service:forecast` needs `events.catalogues.get`, `fdsnws.stations.read`,
`fdsnws.streams.read` and `deformation.solutions.read` (`services/forecast/service.yaml`).

## In the console

The Forecast app has four pages: an overview, Alarm criteria (the alarms service's multi-parameter criteria with back-tests),
Failure forecast (the inverse-rate plot, fits and hindcast) and dv/v (pairs, the combined series and daily correlations).

## Running it

- **Locally:** `scripts/local/demo.sh up` starts it on :8124 when `SCI_PYTHON` is set, with `FORECAST_NOISE_EVERY=300`. A
  quick trial is `FORECAST_STORE=memory KALDERA_TOKEN=... python app.py serve`. `python app.py bench` times one
  station-pair-day.
- **Tests:** `cd services/forecast && pytest -q tests` (`make python-check` also runs ruff and mypy). The tests cover
  the fits, dv/v, inputs, the noise job, HTTP and the contract. `test_store_pg.py` needs `TEST_POSTGRES_URL`. See
  [../getting-started/testing.md](../getting-started/testing.md).
- **End to end:** `make e2e-forecast` (`scripts/e2e/forecast.sh`) runs against the demo. It covers permissions,
  preview, a stored fit with its hindcast, dv/v and a recompute request. It also covers a criteria rule in the alarms
  service: its back-test, the alarm it raises on the board, and its clearing after a rollback.
- **In the cluster:** `deploy/k8s/base/forecast`.
