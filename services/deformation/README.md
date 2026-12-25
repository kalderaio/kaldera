# deformation

Ground deformation of a volcano over HTTP (contracts/openapi/deformation.yaml, port 8113): daily GNSS positions
solved with PRIDE PPP-AR (static 24-hour sessions, IGS20, rapid products then final), velocities, trajectory fits,
baselines, tilt with its temperature correction, EDM lines, event annotations and Mogi source models. The daily jobs
run in the same process. Without real GNSS data (the demo) it serves simulated solutions, flagged as such.

```sh
app.py serve        # the API and the daily jobs (default)
app.py migrate      # apply database migrations
app.py pipeline     # one pass of the daily jobs
app.py tilt-day --station ST01 --day 2026-12-03   # one day's tilt means from the data API, printed
app.py mirror --days 30                           # sync a local product mirror from the archives
```

| Module | What it does |
|---|---|
| `settings.py`, `network.py`, `fleet.py` | Each volcano's geodetic network and its engine, rebuilt when settings change |
| `api.py` | Routes and rules; the server, permissions and database access are the SDK's `kaldera.service` |
| `compute.py`, `fit.py`, `mogi.py`, `geodesy.py` | Derived products and the science |
| `pipeline.py`, `simulate.py` | The daily jobs and the simulated network |
| `rinex.py`, `products.py`, `pride.py`, `mirror.py` | RINEX days, products, PRIDE PPP-AR, the product mirror |
| `store.py`, `migrate.py`, `migrations/` | Postgres (and an in-memory store for tests) |

Tests: `pytest tests` (Postgres tests with `TEST_POSTGRES_URL`; PRIDE's real-day test with `DEFORMATION_PRIDE_BIN`,
`DEFORMATION_PRIDE_TABLES` and `DEFORMATION_PRIDE_SAMPLE`).
