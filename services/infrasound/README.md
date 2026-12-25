# infrasound

Infrasound arrays and dome tracking over HTTP (contracts/openapi/infrasound.yaml, port 8126). Each volcano's arrays
are processed in sliding windows in the manner of PMCC (back-azimuth, apparent velocity, coherence); arrivals from the
vent become explosions or degassing, explosions are posted to the catalogue as automatic, preliminary events, and an
alarm is raised while an explosion's reduced pressure is above the watch level. Fixed cameras' stills give the dome
profile, rockfall and incandescence. The arrays are a settings document per volcano; with
`INFRASOUND_SOURCE=simulation` (the demo) the arrays are synthetic and flagged as simulated.

```sh
app.py serve      # the API, array and camera processing, alarms (default)
app.py migrate    # apply database migrations
app.py seed       # write the arrays and cameras from INFRASOUND_SEED, then exit
```

`INFRASOUND_STORE=memory` keeps everything in memory (trials); the rest of the environment is in `infrasound/cli.py`.

| Module | What it does |
|---|---|
| `array.py`, `detect.py`, `catalogue.py` | Array processing, arrivals and explosions, explosions into the catalogue |
| `cameras.py`, `dome.py` | Per-camera settings, dome profile and rockfall on stills |
| `pipeline.py`, `source.py` | The processing loops (leader only), data from the platform or the simulation |
| `alarms.py`, `settings.py` | The explosion alarm, the arrays per volcano |
| `api.py` | Routes and rules; the server, permissions and database access are the SDK's `kaldera.service` |
| `store.py`, `migrate.py`, `migrations/` | Postgres (and an in-memory store for tests) |

Needs ObsPy, NumPy, SciPy, Pillow and psycopg. Tests: `pytest tests` (Postgres with `TEST_POSTGRES_URL`).
