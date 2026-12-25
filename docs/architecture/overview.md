# Services and data flow

Kaldera is a monitoring platform for volcano observatories. Stations and gateways send telemetry, waveforms and
files to the platform; Go services in `platform/` store, serve and check them; applications in `services/` (mostly
Python) analyse them; and the console in `console/` is how people use all of it. Each observatory runs its own
deployment (a region), and regions federate ([federation.md](federation.md)).

The model behind the resources is in [platform-model.md](platform-model.md), how faults are traced to a layer in
[fault-isolation.md](fault-isolation.md), and who may do what in [auth.md](auth.md). The API of every service is in
the Developer app's API pages, built from `contracts/openapi/`.

## Services

| Service | Port (local) | Does |
|---|---|---|
| `ingest` | 8081 | Takes telemetry batches, waveform records and segment files from stations and gateways. |
| `registry` | 8082 | Places, instruments, assets, links, work log and attachments. |
| `device` | 8084 | Station desired state and heartbeats. |
| `dataapi` | 8085 | Reads observations and segment files (GNSS, camera stills and clips). |
| `projector` | 8086 | Writes Kafka topics into ClickHouse. |
| `wavearchive` | 8087 | The miniSEED archive. |
| `fdsnws` | 8088 | FDSN web services (dataselect, station). |
| `seedlink` | 18000, 8089 | SeedLink, and the console's live waveform feed. |
| `iam` | 8091 | Users, groups, role bindings, tokens, audit. |
| `health` | 8095 | Faults by layer, event streams, storage. |
| `live` | 8096 | Live camera feeds; with MediaMTX (WebRTC 8889, API 9997). |
| `federate` | 8097 | Metadata federation and the archive copy between regions. |
| `qc` | 8098 | Stream quality control and state of health. |
| `events` | 8099 | The event catalogue, alerts and assessments. |
| `fleet` | 8100 | Station agent releases and their staged rollout. |
| `logs` | 8103 | Reads logs from Loki for the console (`logs.lines.read`); stations push their lines to it. |
| `planner` | 8112 | The work plan: tasks, survey plans and their pages, maintenance of the registry's places and equipment ([planner.md](../duty/planner.md)). `planner seed` writes the demo's plan. |
| `broadcast` | 8114 | Contacts, templates and broadcasts sent by email, WhatsApp, SMS and Telegram; every channel simulated in the demo ([broadcast.md](../duty/broadcast.md)). `broadcast seed` writes the demo's contacts and messages. |
| `twin` | 8115 | The digital twin: every node's condition over time, dependencies, impact and forecasts ([twin.md](../analysis/twin.md)). |
| `aviation` | 8117 | Volcano observatory notices for aviation (VONA): compose, the two-person rule, sending through Broadcast and an AFTN stub, notices frozen once sent ([aviation.md](../duty/aviation.md)). `aviation seed` writes sample notices. |
| `access` | 8108 | Remote access: short-lived SSH certificates for servers and sessions to stations ([server-access.md](../operations/server-access.md)). |
| `lahar` | 8116 | Rivers, gauges, flow detectors and lahar warnings ([lahar.md](../measurements/lahar.md)). |
| `obslog` | 8118 | The observation log, shifts and periodic reports ([obslog.md](../duty/obslog.md)). |
| `alarms` | 8119 | The alarm board, routing, the on-call rota and escalation ([alarms.md](../duty/alarms.md)). |
| `gas` | 8120 | Gas geochemistry: DOAS, MultiGAS, samples and the gas alarm ([gas.md](../measurements/gas.md)). |
| `assistant` | 8128 | The AI assistant: private conversations answered by a model provider (off by default) through the platform's read routes, with the person's delegated token; streams turns as server-sent events, counts usage against per-person and per-site daily limits, and keeps conversations for the settings' retention. |
| `backup` | | Command-line copy of buckets, ClickHouse and OpenBao to a second object store, and their restore ([backups.md](../operations/backups.md)). |
| `inventory` | | Command-line import (SeisComP, StationXML, with a dry-run diff) into the registry's stream inventory, and its export. |

The applications in `services/` are Python: the seismic chain (detector, ML picker, locator on 8102, magnitude,
classifier, RSAM, spectral; see [seismic.md](../seismology/seismic.md)), deformation (8113, GNSS with PRIDE PPP-AR,
tilt, EDM; [deformation.md](../measurements/deformation.md)), similarity (8121), ASL (8122), forecast (8124), thermal
(8125), infrasound (8126) and momenttensor (8127). `services/_template/` starts a new one. Each has a guide under
[platform/](../seismology/seismic.md).

Every Go service is built on `platform/internal/server`, which gives them the same behaviour:

- `/healthz` is liveness and never checks dependencies, so a database outage makes replicas unready instead of
  restarting them all; `/readyz` runs the service's dependency checks and turns 503 as soon as shutdown starts.
- Timeouts: header 5 s, read, write and idle 2 min, headers up to 64 kB.
- Every request gets an `X-Request-Id` (the caller's if it is sane), a panic becomes a 500 with its stack logged, and
  `LOG_FORMAT=json` and `LOG_LEVEL` set the logs.
- With `KALDERA_ENV=production` a service refuses to start with a committed development credential (dev tokens,
  database URLs and passwords).
- Request bodies may be gzip ([agent.md](../edge/agent.md)).

## Data flow (target model)

```
 equipment ─▶ edge agent ─────────────▶ front door ─────▶ ingest ─▶ Kafka ─┬▶ ClickHouse (hot)
   (driver)   buffer, policy,            (NATS, region,       validate,    ├▶ waveform ring / SeedLink
              local detectors            outside office)      dedupe        ├▶ Iceberg on Ceph (archive)
                                                                            ├▶ pipelines (Flink, Argo)
                                                                            └▶ subscriptions
 satellites, partner agencies ─▶ catalog harvest (STAC, FDSNWS) ─▶ archive + datasets
```

- The transport key stays `(stream uid, seq)`. Today it is `(station_id, channel_id, seq)`. The new key maps 1:1
  onto the old one, so telemetry stays exactly-once: ingest answers 200 only after every item is in Kafka with
  acks=all (or dead-lettered with a reason), the projector commits offsets only after ClickHouse accepts the rows,
  and `observations` (a ReplacingMergeTree on `(station_id, channel_id, seq)`) collapses a retried reading to one
  row. `make e2e` checks this through outages, `kill -9` and a crash between upload and ack.
- Ingest does not call the registry per sample. It caches the stream table and refuses unknown streams to a
  dead-letter topic, as it does now.
- External sources (Sentinel-1, NISAR, TROPOMI SO₂, thermal hotspot services, partner FDSN nodes) come
  in through the **catalog** service as harvested Dataset items. Each item records its source and licence.
  A satellite appears as a Platform with no Site.
