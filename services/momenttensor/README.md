# momenttensor

Waveform moment tensor inversion for local and volcanic events over HTTP (contracts/openapi/momenttensor.yaml, port
8127). A run inverts an event's preferred origin in the volcano's layered velocity model, adds the result to the event
(`POST /v1/events/{id}/moment-tensors` on the events service) and keeps the observed and synthetic waveforms per
station and component. Analysts queue runs; with `moment_tensor.enabled` an event of main whose magnitude reaches
`auto_min_magnitude`, which has a preferred origin and no moment tensor yet, is queued once per origin. Tuning is the
`moment_tensor` block of each volcano's settings in the events service (Settings → Volcanoes); the model is
`location.model` or one of `location.models` by name.

```sh
app.py serve      # the API, the worker and automatic runs (default)
app.py migrate    # apply database migrations
app.py bench      # time the Green's functions and one inversion of a synthetic event on this machine
```

| Module | What it does |
|---|---|
| `greens.py` | Green's functions of a layered half-space by discrete wavenumber integration |
| `library.py` | Green's function tables computed at run time and cached under `$MOMENTTENSOR_DATA` |
| `waves.py` | Station data: response removal, rotation to Z, R, T, band-pass, resampling |
| `invert.py` | Full, deviatoric and double-couple inversion with per-station time shifts; jackknife |
| `decompose.py` | ISO/CLVD/DC (Vavryčuk 2015), nodal planes, P/T/N axes, M0 and Mw |
| `runner.py`, `worker.py` | One run end to end, and the queue |
| `follower.py` | Automatic runs from the catalogue's change stream (leader only) |
| `settings.py`, `bench.py` | Each volcano's `moment_tensor` settings, the benchmark |
| `api.py`, `server.py`, `authz.py` | Routes, the HTTP server, permissions on the event's catalogue decided by IAM |
| `store.py`, `migrate.py`, `migrations/` | Postgres (and an in-memory store for tests) |

Tests: `pytest tests` (the Green's functions against analytic solutions, recovery of known sources from noisy
synthetics, a run through the data path, the API; Postgres with `TEST_POSTGRES_URL`).

## Method

**Green's functions.** Displacement at the free surface from a point source at depth, integrated over horizontal
wavenumber (Bouchon 1981) at complex frequency (the damping is undone in time). Each layer's P, SV and SH waves are
combined with generalized reflection and transmission matrices (Luco & Apsel 1983; Chen 1993), which carry only
decaying exponentials and so stay stable at any frequency and depth. The source is a jump in the motion-stress vector;
its azimuthal orders give the ten fundamental functions ZSS, ZDS, ZDD, ZEP, RSS, RDS, RDD, REP, TSS and TDS, combined
with the tensor as in Minson & Dreger (2008). The tests check the code against Aki & Richards' whole-space solution
(eq. 4.29, all terms, within 1 %), the free surface's conversion coefficients for P (vertical and oblique) and SH in a
half-space, the Rayleigh wave's speed in Lamb's problem, and interfaces without contrast.

The model's free surface is put at the stations' median elevation (to 100 m); layers above it are cut away. Density
comes from Vp (Brocher 2005), Qs = 50 Vs (km/s) and Qp = 2 Qs (Olsen et al. 2003). Tables hold every distance node
(0.25 km) out to `max_distance_km` for one source-depth node (0.5 km), sampled at five samples per period of the band's
upper corner; a few MB each, computed when first needed and cached by a hash of model, grid, band and code version.
Nothing large is kept in the repository.

**Data.** Displacement with the response removed (ObsPy), rotated to Z, N, E and then R, T, low-passed and
resampled to the tables' sampling, band-passed (zero-phase Butterworth, order 4, the same filter on the Green's
functions), from the origin time for `window_s`.

**Inversion.** Linear least squares for a full or deviatoric tensor; for a double couple a grid search over strike,
dip and rake (10° then 2°) with the best positive M0, on the normal equations. Each station gets a time shift of at
most `max_time_shift_s`: first where its data are best explained by any tensor, then alternately with the inversion
until the shifts settle. Stations are weighted by distance over the mean distance. Variance reduction per station and
overall; with four stations or more a jackknife over stations gives the uncertainty of the elements, Mw and the DC
fraction. M0 is Vavryčuk's |M_ISO| + |M_CLVD| + M_DC; Mw = (log10 M0 − 9.1) / 1.5.

## Licences

Only permissively licensed code is linked: NumPy and SciPy (BSD-3), psycopg (LGPL-3, used unmodified as a library),
ObsPy (LGPL-3, used unmodified as a library, as in the other event services). The wavenumber integration is written
here from the published method.

- **MTUQ** (BSD-2) would be compatible, but it brings no Green's functions for a local layered model (it reads
  AxiSEM/Instaseis databases, syngine or FK outputs), and its grid search adds little to the normal-equation search
  here; not used.
- **Pyrocko, fomosto and QSEIS** are GPL-3. Linking them is excluded. Running QSEIS as a separate program (as the
  locator runs NonLinLoc) would be legally possible, but it would put another GPL binary with its source obligations in
  the image and a Fortran build in the air-gapped pipeline, for something the service can compute itself; not used.
- **Zhu's fk** has no clear licence, and Herrmann's Computer Programs in Seismology restrict redistribution; neither is
  used or copied.
