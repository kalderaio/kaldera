# Lahar & rain

Lahar & rain watches the rain over a volcano's river catchments and the flow in its river channels. It raises each
river's alarm and helps warn the villages, bridges and sand-mining sites downstream before a lahar arrives. The
console app is `console/apps/lahar`. The service is `platform/cmd/lahar` with its code in `platform/internal/lahar`,
and its contract is `contracts/openapi/lahar.yaml`.

## What it holds

| Thing | What it is |
|---|---|
| River | A channel line drawn from the summit down, its catchment polygon, the sector it drains, the deposit volume available to remobilise, its thresholds and its warning setup (Broadcast template, groups, area). |
| Place | A village, bridge, sand-mining site, road crossing or check dam on a river, at a distance from the summit, with its population. |
| Rain gauge | A gauge at a position and elevation that serves one or more catchments. It may name a registry site and a telemetry station and channel. |
| Detector | An acoustic flow monitor, seismic amplitude channel or water-level sensor on a river, at a distance from the summit. It may name a registry site, a telemetry station and channel, and a camera. |
| Reading | One value from a gauge (rain in mm per interval) or a detector (amplitude, or water level in cm) at a time. |
| Flow event | A flow found by the detection job: the detectors that saw it with onset and peak, the front speed, the arrivals at the places below, and its review (pending, confirmed, rejected). |
| Alarm | A river's acknowledgement and the warnings recorded for it. The state itself is computed on every read. |
| Lahar | The record of a lahar: start and end, the season, the detection it came from, the rain before it, its reach and volume, its impact and the warnings sent. |

## The alarm

Each river is in one of four states, worst first (normal when none of these holds):
- **flow** while a detection on the river is less than three hours old and not rejected;
- **warning** or **watch** when the catchment's rain crosses a threshold. The catchment's rain is the mean of its
  gauges that report. The thresholds are 1-hour, 3-hour and 24-hour rain, the storm total, and the intensity-duration
  curve I = a·D^−b against the storm's mean intensity.

A storm ends after three hours with less than 0.5 mm per hour. Antecedent rain is the past seven days. Effective
antecedent rain halves every three days. An acknowledgement holds until the state changes. A gauge with no report for
20 minutes is late, and after 60 minutes it has stopped. A detector with no reading for 20 minutes is offline.

The defaults for a new river are: 1 h 20/40 mm, 3 h 40/70 mm, 24 h 80/120 mm, storm 60/100 mm, curves a = 30 and 45
with b = 0.6, and flow detection at 800 counts for 120 s, with watch at 300.

## Detection

Every replica runs detection every 30 s (`LAHAR_DETECT_EVERY`). The pass runs inside the write transaction under the
service's advisory lock, so replicas take turns and no Lease is needed. A detector opens a flow event when its
per-minute amplitude stays at or above the river's detection threshold for the minimum duration. The river must have
had no detection in the hour before. While the event is open, another detector on the river that sees the same add its
sighting. The first and last sightings give the front speed. Without a measured speed, arrivals assume 5 m/s. A
rejected event takes no new sightings, and rejecting it ends the flow alarm.

## Warnings

Send lahar warning opens a Broadcast draft prefilled from the river's template, groups and area, with the places
below and the times. A flow or warning state adds CAP and asks for acknowledgement. Broadcast's own rules approve and
send it. The app records the broadcast on the alarm (`POST /v1/alarms/{river}/warnings`). A lahar recorded from the
detection keeps those warnings, so the lead time is known.

## Hazard zones

When the volcano has a [hazard zone map](../architecture/settings.md#hazard-zones), the overview draws it under the
rivers and names the zone of each place, gauge and detector. The rain map can show the zones' outlines; they are off
at first there, so that the rain colours stay easy to read. The zones do not change any alarm.

## Readings

Readings come in three ways:
- **Telemetry:** a gauge or detector that names a station and channel is copied from the data API
  (`/v1/observations`) each pass, as `service:lahar`.
- **Posted:** a writer service posts readings to `POST /v1/readings` (permission `lahar.readings.write`, relation
  `writer` on the platform, not delegable to people).
- **Sample:** for the demo only, `LAHAR_SIMULATE=true` writes sample readings every minute. It is refused in
  production.

## Who may do what

Permissions are on the platform (the `lahar.*` section of `contracts/authz/permissions.yaml`):
- viewers read everything;
- analysts and operators acknowledge alarms and record lahars;
- analysts review detections;
- operators record warnings;
- reviewers change rivers, places, gauges, detectors, thresholds and warning setups.

## Running it

- **Locally:** `scripts/local/demo.sh up` creates the database, issues the service token, runs `lahar seed` (sample rivers,
  gauges, detectors, detections and lahars for the registry's first volcano, written only when there are no rivers),
  and starts the service on :8116 with simulated readings. The season starts in November (`LAHAR_SEASON_START_MONTH`).
- **Tests:** `go test ./internal/lahar/` runs on an in-memory store with the same rules. Set `TEST_POSTGRES_URL` to run
  on Postgres.
- **End to end:** `make e2e-lahar` runs against the demo with real sign-ins. It posts readings, waits for the
  detection, acknowledges, records a Broadcast warning, reviews and records a lahar, then removes what it made.
- **In the cluster:** `deploy/k8s/base/lahar`. A migration Job runs first, then two replicas run with
  `LAHAR_MIGRATE=check`. The secrets are `lahar-database` and `lahar-service-token`, an IAM service token for
  `service:lahar` stored in OpenBao at `platform/lahar-service-token`. Grant it viewer and writer on the platform.
