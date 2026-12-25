# locator

Hypocentres for catalogue events. It follows the catalogue's change stream and locates each new or re-picked event
from its P and S picks (three stations and four phases at least), writing the origin to the catalogue. Each method
writes its own origin and the catalogue prefers one per the volcano's `location.preference`. See the docstring of the
`locator` package for the methods and their rules.

Where a volcano's `picks.associator` is on, the leader also groups the catalogue's unassociated P and S picks into
automatic events by travel time, which are then located like any new event.

It works on the main catalogue, and on any other whose `settings.automatic` includes `locate`: it follows the
change stream of every catalogue it may read (`catalogue=*`) and keeps those.

- **nonlinloc-&lt;model&gt;-v&lt;version&gt;**: NonLinLoc in the volcano's layered model (`location.model`), oct-tree
  search with the EDT likelihood, travel-time grids cached per model and station set.
- **grid-l2-homogeneous-v1**: the homogeneous grid search, when the volcano has no layered model or
  `location.method` is `homogeneous`.
- **growclust-&lt;model&gt;-v&lt;version&gt;**: GrowClust relative relocation, as a batch.

Settings, per volcano in the events configuration (served by GET /v1/volcanoes):

```json
"location": {
  "summit": {"lat": -7.54, "lon": 100.45, "elevation_m": 2930}, "radius_km": 10, "max_depth_km": 15,
  "vp_km_s": 2.5, "vp_vs": 1.73,
  "method": "nonlinloc",
  "model": {"name": "generic-andesitic", "version": 1, "calibrated": false,
            "layers": [{"top_km": -3.0, "vp_km_s": 2.5, "vp_vs": 1.73}, {"top_km": 0.0, "vp_km_s": 4.0, "vp_vs": 1.73}]},
  "search": {"grid_km": 0.1, "timeout_s": 60, "max_rms_s": 0.5},
  "corrections": {"enabled": false, "path": ""},
  "relocation": {"max_pair_km": 2, "min_cc": 0.7, "max_neighbours": 20, "p_window_s": [-0.1, 0.4],
                 "s_window_s": [-0.2, 0.8], "filter_hz": [2, 15], "bootstrap": 30},
  "preference": ["manual", "relocated", "absolute", "homogeneous"]
}
```

`top_km` is below sea level (negative above it). Change `version` whenever the layers change, so origins from
different models never mix under one method name. The default model is a generic andesitic stratovolcano profile and
is marked uncalibrated: depths are only as good as the model and the station corrections.

`location.models` lists other layered models (each like `model`) that analysts may locate or relocate in.

HTTP (`LOCATOR_HTTP`, contracts/openapi/locator.yaml): `POST /v1/events/{id}/locate` locates one event as an analyst
asks (picks turned on or off and weighted, one of the volcano's models or `homogeneous`, a free or fixed depth) and
stores nothing; the console saves the result as the analyst's origin through the catalogue. It needs
`events.events.update` on the event, asked of IAM (`LOCATOR_IAM_URL`) with the caller's token.

Relocation runs: the leader claims the runs reviewers queue on the catalogue (`/v1/relocations`, catalogues it
follows), relocates their events with the run's options (correlation on or off, `max_pair_km`, model), reports
progress and posts the relocated origins; nothing is written to the events until the reviewer accepts the run.

Commands (`python app.py …`; times are RFC 3339 or hours ago, as `-48h`):

- Follow the catalogue (the default); `/healthz` and `/readyz` on `LOCATOR_HTTP` (default `:8102`).
- `--event <id>`: locate one event and print the origin, writing nothing.
- `locate --volcano V --start S [--end E] [--again]`: locate a period's events lacking an origin of the volcano's
  method.
- `relocate --volcano V --start S [--end E] [--dry-run] [--no-waveforms]`: relocate a period's NonLinLoc origins.
  Run it nightly or for a swarm.
- `corrections --volcano V --start S [--end E] [--dry-run]`: estimate station corrections from a period's
  well-located events; they apply once `corrections.enabled` is set.

Environment: `KALDERA_TOKEN` (`service:locator`: viewer of the stations, locator on the catalogues), `KALDERA_EVENTS_URL`, `KALDERA_FDSN_URL`;
`LOCATOR_TOOLS`, the directory with `NLLoc`, `Vel2Grid`, `Grid2Time` and `growclust` (else they are looked up on
`PATH`); `LOCATOR_DATA`, where travel-time grids and station corrections are kept (default a `locator` directory
in the temporary directory); `LOCATOR_BACKFILL`, hours located on start (default 24).

NonLinLoc (A. Lomax) and GrowClust (D. Trugman, P. Shearer) are GPL-3 programs, built from pinned sources by
`scripts/tools/build-location-tools.sh` (`make location-tools`) and in the locator's image, with their licences in
`licenses/` next to them. The locator runs them as separate programs and does not link them.

Needs ObsPy, NumPy and SciPy. Tests: `python -m pytest -q tests`; with the tools built in `bin/location-tools`,
they also locate synthetic events with NonLinLoc and relocate a synthetic cluster with GrowClust.

Code: the `locator` package (its docstring carries the rules): `config` (settings), `nonlinloc`, `relocate`, `locate`
and `grid` (the homogeneous method), `trial` (an analyst's location), `api` (HTTP), `runs` (relocation runs),
`follower` (the catalogue), `associate` and `associating` (the associator), `geometry` and `velocity`, `cli`;
`app.py` only starts it.
