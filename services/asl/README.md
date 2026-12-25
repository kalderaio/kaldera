# asl

Amplitude source location and reduced displacement over HTTP (contracts/openapi/asl.yaml, port 8122). Sources
without clear onsets (rockfalls, pyroclastic density currents, lahars, tremor) are located from the decay of
amplitude across stations: a grid search around the summit, on the twin's elevation model where there is one, with
surface- or body-wave spreading, anelastic attenuation and station site factors. Each window's location carries its
misfit and a 1-sigma ellipse. Reduced displacement (body and surface forms) is computed per station and minute from
response-corrected displacement and published as the stations' DR derived streams. Site factors can be calibrated
from chosen located events by coda normalisation, and reviewed before they go into the settings. Tuning is the `asl`
block of each volcano's settings in the events service (Settings → Volcanoes).

```sh
app.py serve                                   # the API, the live computation and calibrations (default)
app.py migrate                                 # apply database migrations
app.py once --volcano v --start T0 --end T1    # compute a range now
app.py bench                                   # one hour of 1-minute windows on a 100×100 grid
```

Tests: `pytest tests` (synthetic sources with known positions, DR against a hand calculation, coda normalisation;
Postgres with `TEST_POSTGRES_URL`).
