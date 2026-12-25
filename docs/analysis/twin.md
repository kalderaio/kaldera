# Digital twin

The twin service (`platform/cmd/twin`, `platform/internal/twin`) models the monitoring network as one graph:
stations, posts and offices, links, power supplies, gateways and acquisition computers. It keeps each node's
condition over time, knows what depends on what, works out what a failure would take down, and forecasts when a
wearing condition will cross its limit. The Digital twin app in the console (`console/apps/twin`) reads it. The API
is `contracts/openapi/twin.yaml`.

The twin is built from the services that own each fact (registry, device, health and quality control, Planner,
events, deformation) and is never a source of truth itself, so it can be rebuilt from them. It adds no new way to
change the field: work goes through a station's desired state, Planner tasks and Broadcast.

## Sources

The twin owns no field data. Every `TWIN_POLL_EVERY` (30 s by default) each replica reads its sources as
`service:twin`:

| Source | What the twin takes |
|---|---|
| Registry `/v1/network`, `/v1/changes` | The structure: sites, stations, links, assets, acquisitions; the change log |
| Device `/v1/gateways`, `/v1/stations/status` | Gateway reports (streams carried, link probes), station status, desired configuration |
| Quality control `/v1/qc/streams`, `/v1/qc/soh` | Stream flags, latency, state of health now and its history (for forecasts) |
| Health `/v1/incidents/history` | Incidents, for the change log |
| Planner `/v1/maintenance`, `/v1/tasks` | Visits and task status, for the change log and to close predictions |
| Events `/v1/events` (of the catalogue) | The recent events an impact is judged against (P picks) |

If a source does not answer, the twin keeps its last reading and logs a warning. A change to the registry or to the
gateway reports rebuilds the graph at the next poll. Fleet rollouts are not read, because their route needs an
operator of the platform. Changes to the desired agent build show up in the device status, and the twin records
them as `fleet` firmware changes.

`service:twin` is a viewer of the platform and of the catalogue it uses (`TWIN_CATALOGUE`, `main` by default). It is
also a precise-location reader of the platform, so coverage can use every station's coordinates. The twin passes
coordinates on only to callers who may read them. Locally the token and grants are in
`deploy/local/config/tokens.json` and `deploy/local/config/authz-seed.yaml`.

In a cluster, set it up once after IAM is running:

1. In the console's Identity & access, issue a service token (kind service, subject `twin`) and store it in OpenBao at
   `platform/twin-service-token` (property `token`).
2. In Access, grant `service:twin` three roles: viewer of the platform, precise-location reader of the platform, and
   viewer of the catalogue it reads (`TWIN_CATALOGUE`).

Without the precise-location role, the registry hides restricted stations' coordinates from the twin, and impact
analysis reports no located area. The restricted demo user in the local seed exists only to test per-object
filtering and is not set up in a cluster.

The demo's quality-control history starts when the stack starts. `scripts/local/demo.sh` therefore runs
`scripts/local/seed-soh-history.py`, which writes 14 days of sample state of health before each station's first real
reading (ST04's battery declines), so forecasts and predictions can be tried. It never runs in a cluster.

## Condition and dependencies

An edge from A to B means A needs B. Edges of one node that share a group are alternatives. For example, two
gateways that carry the same streams are alternatives. A failure takes down every node that has no alternative
left. A node that loses one alternative but keeps another is degraded. The root causes are taken from the sources:

- a gateway that is offline (`gateway-offline`)
- a link that no gateway reaches (`link-down`)
- a station whose streams are all dead (`no-data`)

The failure then spreads to the nodes that depend on these (`upstream:<node>`). Stations are also degraded by
quality-control flags, state-of-health flags, an unlocked GPS, an offline agent, or stopped streams. A link is
degraded when its loss reaches the fault limit.

## History

The Lease holder (`LEADER_LEASE`) keeps the history in PostgreSQL:

- `twin_snapshots`: every node's state, once per UTC day.
- `twin_state_changes`: each significant change of state (condition, reasons, configuration, or a metric that moved
  by more than its threshold).
- `twin_hours`: the worst condition per node and hour, used by the timeline.
- `twin_changes`: the merged change log. It holds the twin's own condition changes, configuration and firmware
  changes from the device status, registry changes, health incidents, Planner visits and task activity.
- `twin_samples`: hourly link loss and storage, used by forecasts.

The state at a past time is that day's snapshot with the later state changes applied. Times from the latest poll on
are answered live. A time inside the kept history but before the twin's first record has every node unknown
(`not-recorded`). History older than `TWIN_RETENTION_DAYS` (30 by default) is pruned every hour. A longer retention
only needs a larger value.

## Impact

`POST /v1/impact` fails the given nodes on the graph as it stands now (or at `at`) and reports:

- the nodes that go down or lose redundancy
- the stations and channels lost
- a coverage grid before and after
- the effect on recent catalogue events

A node that was already down before the failure is not counted again, but the failed nodes are always shown as
failed.

Coverage is a screening measure based on station geometry. A cell is located well when it has four or more stations
within 10 km and an azimuthal gap of at most 180°. It is located fairly with three stations and a gap of at most
270°. Otherwise it is detected only.

An event is affected when it loses at least one of the stations that picked its P phase. It can no longer be located
when it falls from four or more such stations to fewer than four. Events without picks are judged by the stations
within detection distance for their magnitude. Scenarios (`twin_scenarios`) are shared by everyone who may list
them.

## Forecasts and predictions

Every `TWIN_FORECAST_EVERY` (15 min by default) the Lease holder fits a straight line to each real series:

- battery voltage (daily minimum) and mass position (daily maximum, the component furthest off centre), from
  quality control's state-of-health history
- link loss and storage, from the twin's own hourly samples

The line is projected 30 days ahead with a 2σ band. Battery and mass-position limits come from quality control. The
limits for link loss (5 %, 20 %) and storage (80 %, 95 %) are the twin's own. With less than three days of history,
the line is fitted to hourly values and drawn, but it gives no crossing date. A diurnal cycle would otherwise look
like a trend.

A forecast becomes a prediction when it crosses a limit within 45 days with a confidence of 0.25 or more.
Confidence is r² × history length (days/14, at most 1) × a factor that falls from 1 towards 0.4 the further ahead
the crossing is. The act-by date is the
crossing minus the lead time for that kind of work: 3 days for battery, mass recentring and links, 2 days for
storage. A prediction carries an action code (`replace_battery`, `recentre_mass`, `free_storage`, `inspect_link`),
and the console words it.

People can dismiss a prediction (a reason is required) or restore it. The console creates the Planner task with the
caller's own Planner permission and then records it with `POST /v1/predictions/{id}/task`, which marks the
prediction planned. A prediction closes when it is no longer forecast, or when its task is done or cancelled.

In the demo, quality control keeps about a day of state-of-health history. The simulated battery follows a daily
cycle, and mass position is constant. So the demo gives hourly battery and mass-position forecasts with no crossing
and no prediction. No gateway probes the ST04 link and no host reports storage, so those have no forecast.

## Volcano

The twin also models each volcano in the registry as one place where several measurements meet. It reads them at
request time from the services that own them, as its own principal, and keeps only forward-model runs.

- **Fused state** (`GET /v1/volcanoes/{id}/state?from&to&step`): binned by hour (the default up to 7 days) or day,
  at most 366 days and 2000 bins. Each part reports its own status (`ok`, `forbidden`, `unavailable`,
  `not_configured`, `later`), so one missing source never hides the others.
  - Seismicity by event type and the b-value series come from the events service.
  - RSAM and the frequency index come from the station streams of the volcano's stations, through fdsnws. Each bin
    holds the median of the bucket minimums and the peak.
  - Displacement per station comes from the deformation service's daily solutions, with a trailing 30-day radial
    rate. When each source model was fitted is marked on the same axis.
  - The alert level is the level in force at each bin's end.
  - Thermal comes from the thermal service (`thermal.data.read`): each camera's regions of interest with their limit,
    latest reading in the region's metric, hottest reading and anomaly count per bin; satellite hotspot pixels and
    the highest overpass VRP per bin; and the thermal alarms standing now.
  - Gas is a placeholder (`later`).
- **Scene** (`GET /v1/volcanoes/{id}/scene?at&days`): the volcano as it was at a time, up to 5 years back. It includes:
  - stations in a local frame centred on the summit, with their observed velocities over the 90 days before `at`;
  - what the preferred Mogi model in force at `at` predicts there, and that source's position and depth;
  - the hypocentres of the days before `at` (at most 3000, the largest first);
  - terrain from SRTM tiles under `TWIN_DEM_DIR`, when set. Without it, the console draws the ground as a profile
    through the summit and the station heights, and says it is schematic.
  - The dome outline, lahar paths and ash fall are listed as later layers.
- **Terrain** (`GET /v1/volcanoes/{id}/terrain?half_km&cols`): the elevation model alone, on a square grid centred on the
  summit, for the console's 3D hypocentres.
  - `half_km` is half the square's side (0.5 to 30, default 8) and `cols` the points along a side (2 to 301, default
    161). Heights are metres above sea level, and null where a tile has no value.
  - `terrain` is null when `TWIN_DEM_DIR` is unset or has no tile there. A volcano without a summit answers 422.
- **Forward models** (`POST /v1/volcanoes/{id}/forward`): a Mogi point source or an Okada (1985) rectangular
  dislocation in an elastic half-space (Poisson's ratio 0.25). Position is measured from the summit and depth below it,
  as the deformation service does.
  - The answer gives the predicted velocity at every deformation station, the residual against the observed velocity
    over the chosen window (90 days by default), the normalised residual, the weighted RMS, the reduced χ², the
    variance reduction, radial tilt at tilt stations, and a 41 × 41 uplift field.
  - The Mogi predictions match the deformation service's own to within a few hundredths of a mm/yr.
- **Runs** (`/v1/volcanoes/{id}/runs`): a forward model saved with its inputs, window and result. A run can be renamed
  or have its notes changed. Its source and window cannot change: save a new run instead.

## Who may do what

| Permission | Allows |
|---|---|
| `twin.state.read` | Graph, snapshot, timeline, changes, summary |
| `twin.impact.simulate` | Impact |
| `twin.scenarios.list` / `twin.scenarios.update` | Read / save, change and delete scenarios |
| `twin.forecasts.read` | Forecasts and predictions |
| `twin.predictions.update` | Dismiss, restore, record a task |
| `twin.volcanoes.read` (on a volcano) | Volcano list, fused state, scene, terrain, forward models |
| `twin.forwardRuns.list` (on a volcano) / `twin.forwardRuns.update` | Read / save, rename and delete runs |

These permissions apply to the platform, and holding one there shows everything. A caller who does not hold it sees
only the nodes they may read through `twin.stations.read`, `twin.sites.read`, `twin.links.read` and
`twin.assets.read`. These use the same relations as the registry. If the caller may read none of them, the answer is
403. Gateways, link probe metrics, health incidents and the Planner's records are platform-wide in their own
services, so only platform readers see them. A reason that names a hidden node is given bare (`upstream`,
`redundancy`). Recent events need `events.catalogues.get` on the catalogue. Every change writes an audit record with
the resource's full name (`twin_scenario`, `twin_prediction`).

## Running it

Locally, `scripts/local/demo.sh up` starts the twin on :8115. It polls every 15 s and keeps its history in the `twin`
database. `scripts/e2e/twin.sh` checks the following against the running demo:

- the graph
- as-of reconstruction after a desired-state change
- impact of one gateway against both
- scenarios
- predictions, when the demo yields any
- a person who may read two stations only

`scripts/e2e/twin-volcano.sh` (`make e2e-twin-volcano`) checks the fused state, the scene now and before the source
model, Mogi against the deformation service, Okada, validation, runs and who may see them.

In a cluster, `deploy/k8s/base/twin` runs two replicas with a PodDisruptionBudget, a Lease role, and network
policies to its sources and PostgreSQL. The `twin-migrate` PreSync job applies the schema. The secrets
`twin-database` and `twin-service-token` come from OpenBao.

| Setting | Default |
|---|---|
| `TWIN_ADDR` | `:8115` |
| `TWIN_DATABASE_URL` | Required in production; without it, history is kept in memory |
| `TWIN_MIGRATE` | `auto`, or `check` (the cluster) |
| `TWIN_REGISTRY_URL`, `TWIN_DEVICE_URL`, `TWIN_QC_URL`, `TWIN_HEALTH_URL`, `TWIN_PLANNER_URL`, `TWIN_EVENTS_URL` | The sources; the registry is required in production |
| `TWIN_CATALOGUE` | `main` |
| `TWIN_DEFORMATION_URL`, `TWIN_FDSNWS_URL` | Deformation solutions and models; RSAM and spectral streams |
| `TWIN_THERMAL_URL` | Thermal cameras, regions of interest, hotspots and alarms |
| `TWIN_DEM_DIR` | SRTM `.hgt` tiles for the scene's terrain and the 3D hypocentres; unset draws a schematic ground in the scene and none in 3D |
| `TWIN_SERVICE_TOKEN_FILE` or `TWIN_TOKEN` | The twin's own token |
| `TWIN_POLL_EVERY` | `30s` |
| `TWIN_FORECAST_EVERY` | `15m` |
| `TWIN_RETENTION_DAYS` | `30` |
| `LEADER_LEASE`, `POD_NAME`, `POD_NAMESPACE` | The Lease that picks the replica that records |
