# forecast

Forecasting tools over HTTP (contracts/openapi/forecast.yaml, port 8124): the failure forecast method (inverse rate,
linear and maximum-likelihood fits, hindcast skill) on event rate, RSAM, DR or tilt rate, and ambient-noise dv/v
(daily correlations stored compactly, stretching) for the pairs in the `noise` block of each volcano's settings in
the events service. Results are decision support. The daily noise job runs in the same process, on the leader only.

```sh
app.py serve      # the API and the daily noise job (default)
app.py migrate    # apply database migrations
app.py bench      # one station-pair-day prepared, correlated and stored on this machine
```

`FORECAST_STORE=memory` keeps everything in memory (trials); the rest of the environment is in `forecast/cli.py`.

| Module | What it does |
|---|---|
| `ffm.py`, `forecasts.py`, `inputs.py` | The failure forecast method, a forecast from a series, the series read from the platform |
| `dvv.py`, `noise.py` | Correlations and dv/v by stretching, the daily noise job |
| `settings.py` | The volcanoes' `noise` settings |
| `api.py` | Routes and rules; the server, permissions and database access are the SDK's `kaldera.service` |
| `store.py`, `migrate.py`, `migrations/` | Postgres (and an in-memory store for tests) |

Needs NumPy, SciPy, ObsPy and psycopg. Tests: `pytest tests` (Postgres with `TEST_POSTGRES_URL`).
