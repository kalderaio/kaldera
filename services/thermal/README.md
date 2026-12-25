# thermal

Thermal monitoring over HTTP (contracts/openapi/thermal.yaml, port 8125): ROI temperatures from the platform's thermal
camera stills with a rolling baseline and anomalies, satellite hotspots (FIRMS CSV, MODIS and VIIRS) matched to
volcanoes with their volcanic radiative power, and InSAR products processed elsewhere (LiCSAR, LiCSBAS, velocity maps)
imported as GeoTIFFs, with rasters in the object store. Alarm conditions are polled by the alarm system. Hotspots are
uploaded by default; the online FIRMS fetcher is off, since sites are air-gapped.

```sh
app.py serve                                     # the API, the camera collector, alarms, the fetcher if on (default)
app.py migrate                                   # apply database migrations
app.py import-hotspots FILE [--dry-run]          # a FIRMS CSV from a shell
app.py import-insar FILE --volcano V [--kind …]  # a GeoTIFF or ZIP of GeoTIFFs from a shell
app.py samples --lon X --lat Y --out DIR         # synthetic FIRMS and LiCSBAS sample files
```

`THERMAL_STORE=memory` and `THERMAL_OBJECTS=memory` keep everything in memory (trials); the rest of the environment
is in `thermal/cli.py`.

| Module | What it does |
|---|---|
| `cameras.py`, `frames.py`, `analysis.py` | The thermal cameras and their collector, temperatures from a frame, ROI anomalies |
| `firms.py`, `hotspots.py` | FIRMS records and VRP, uploads and the optional fetcher |
| `insar.py`, `objstore.py` | InSAR imports, the S3 object store |
| `alarms.py`, `settings.py`, `samples.py` | Alarm conditions, per-volcano and per-camera settings, sample files |
| `api.py`, `server.py`, `authz.py` | Routes and rules, the HTTP server, permissions decided by IAM |
| `store.py`, `migrate.py`, `migrations/` | Postgres (and an in-memory store for tests) |

Needs NumPy, Pillow and psycopg. Tests: `pytest tests` (Postgres with `TEST_POSTGRES_URL`).
