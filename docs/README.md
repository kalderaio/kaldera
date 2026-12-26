# Kaldera developer documentation

English · [Bahasa Indonesia](id/README.md)

Kaldera is a monitoring platform for volcano observatories. Stations and gateways send seismic waveforms,
telemetry and files; platform services store, check and serve them; applications analyse them; and the web console
is where people work with all of it. Each observatory runs its own deployment, and deployments federate.

These guides are the developers' source of truth. The console's Developer app shows them, grouped by the sections
below and in this order, beside the API reference built from `contracts/openapi/`, the authorization model and the
SDKs. A new guide in one of these folders appears there without any configuration; list it here to place it.

Translations are in a folder per language (`id/`), at the same paths. The Developer app shows a guide in the reader's
language, or in English when it is not translated; [CONTRIBUTING.md](../CONTRIBUTING.md#translating-a-guide) says how to
add one.

Start with [Running the platform locally](getting-started/running.md), then
[Services and data flow](architecture/overview.md).

## Getting started

| Guide | For |
|---|---|
| [running.md](getting-started/running.md) | Requirements, the demo, running services by hand, authorization locally. |
| [repository.md](getting-started/repository.md) | Where things are in the repository. |
| [testing.md](getting-started/testing.md) | `make` targets, unit tests, database tests and the end-to-end suites. |

## Architecture

| Guide | For |
|---|---|
| [overview.md](architecture/overview.md) | Every service and its port, what all Go services share, and how data flows. |
| [platform-model.md](architecture/platform-model.md) | The platform model: layers, planes, the resource envelope, core resources and standards. |
| [fault-isolation.md](architecture/fault-isolation.md) | How a fault is traced to a layer, and which team owns each layer. |
| [auth.md](architecture/auth.md) | Principals, Ed25519 tokens, device certificates, OpenFGA roles and permissions, app access. |
| [settings.md](architecture/settings.md) | Settings kept in the database: settings documents, per-volcano tuning, platform settings. |
| [federation.md](architecture/federation.md) | Regions, observatories and what crosses between them; working when cut off. |

## Seismology

| Guide | For |
|---|---|
| [seismic.md](seismology/seismic.md) | The seismic chain: ingest, detection, picking, location, magnitude, classification, catalogues, alerts. |
| [similarity.md](seismology/similarity.md) | Multiplet families and template matching. |
| [asl.md](seismology/asl.md) | Amplitude source location and reduced displacement. |
| [noise-qc.md](seismology/noise-qc.md) | Stream quality control, state of health and noise (PPSD). |
| [validation.md](seismology/validation.md) | What is checked against ObsPy, how closely it agrees, and known differences. |
| [standards-exchange.md](seismology/standards-exchange.md) | SeedLink, FDSN web services, StationXML and QuakeML with SeisComP and ObsPy. |

## Other measurements

| Guide | For |
|---|---|
| [deformation.md](measurements/deformation.md) | The daily GNSS pipeline with PRIDE PPP-AR, derived products and models. |
| [gas.md](measurements/gas.md) | DOAS SO2 flux, MultiGAS ratios, fumarole campaigns and the gas alarm. |
| [thermal.md](measurements/thermal.md) | Thermal cameras, satellite hotspots and InSAR imports. |
| [infrasound.md](measurements/infrasound.md) | Infrasound arrays, explosions, and dome tracking from cameras. |
| [cameras.md](measurements/cameras.md) | Camera stills and clips as segment streams, and live video through the relay. |
| [lahar.md](measurements/lahar.md) | Rivers, gauges, flow detectors and lahar warnings. |

## Duty and warnings

| Guide | For |
|---|---|
| [eruption.md](duty/eruption.md) | The eruption page: declaring an eruption, what waits, and what happened. |
| [alarms.md](duty/alarms.md) | The alarm board, routing, the on-call rota and escalation. |
| [obslog.md](duty/obslog.md) | The observation log, shifts and periodic reports. |
| [planner.md](duty/planner.md) | Tasks, survey plans and maintenance. |
| [broadcast.md](duty/broadcast.md) | Contacts, templates, the two-person rule and sending. |
| [aviation.md](duty/aviation.md) | VONA notices: numbering, the two-person rule, delivery. |

## Forecasts and analysis

| Guide | For |
|---|---|
| [forecast.md](analysis/forecast.md) | Failure forecasts and seismic velocity changes (dv/v). |
| [correlate.md](analysis/correlate.md) | Several measurements on one time axis: relationships, boards and templates. |
| [twin.md](analysis/twin.md) | The digital twin: condition, dependencies, impact and forecasts. |
| [notebooks.md](analysis/notebooks.md) | A JupyterLab per researcher. |
| [assistant.md](analysis/assistant.md) | The AI assistant: data rules, providers per site, limits, costs, permissions and evaluation. |

## Console

| Guide | For |
|---|---|
| [overview.md](console/overview.md) | The shell, the packages, the apps, tests. |
| [build-an-app.md](console/build-an-app.md) | Building a built-in or third-party app, and the permissions it declares. |
| [design.md](console/design.md) | Design rules: visual first, the screen used wisely, English and Indonesian, 12 px minimum, accessibility. |

## Edge

| Guide | For |
|---|---|
| [agent.md](edge/agent.md) | The station agent: how it talks to the platform, drivers, building, logs. |
| [gateway.md](edge/gateway.md) | The acquisition gateway: Scream! and SeedLink 3.1 sources, configuration, gaps, health. |
| [sdk.md](edge/sdk.md) | Programs on the station with the edge SDK (Go, Rust, Python). |
| [fleet.md](edge/fleet.md) | Signed agent updates and programs, rolled out in rings. |
| [station-access.md](edge/station-access.md) | Time-limited remote access to a station through the agent. |

## Operations

| Guide | For |
|---|---|
| [deployment.md](operations/deployment.md) | Installing an office cluster: operators, sync waves, Kafka, site data, OpenStack. |
| [releases.md](operations/releases.md) | Versions, what a release holds, signing, the air gap, upgrades and rollback. |
| [secrets.md](operations/secrets.md) | OpenBao and External Secrets, OpenFGA in the cluster, token signing keys. |
| [backups.md](operations/backups.md) | What is backed up, where, and what is not. |
| [errors.md](operations/errors.md) | Every error code: why it happens and what to do. |
| [monitoring.md](operations/monitoring.md) | The health service, probes, incidents and logs. |
| [watchdog.md](operations/watchdog.md) | A small program on another machine that tells people when Kaldera itself goes silent. |
| [storage-and-scaling.md](operations/storage-and-scaling.md) | What grows and how to make room; what scales and what is elected. |
| [server-access.md](operations/server-access.md) | SSH to servers through the private network with short-lived certificates. |
| [site-data.md](operations/site-data.md) | Exporting, reviewing and importing an observatory's master data as a bundle of YAML files. |

Operational runbooks (building the office cluster, acceptance drills) are in the console's Help centre; their source
is `console/packages/shell/src/help/runbooks/`.
