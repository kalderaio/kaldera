# Layers, contracts and fault isolation

## The question this answers

When data stops, or an application shows something wrong, the first question is: **which layer is at fault?**
Is it the volcano station (power, sensor), the radio link, the acquisition software, the stream metadata,
the platform's data services, or the application? A cloud answers this with a strict layering. Each layer has a
contract, a health signal, and an owner, and a fault is attributed to the lowest layer that is unhealthy.
This document applies the same discipline to the monitoring platform.

## The layers

```
 ┌───────────────────────────────────────────────────────────────────────────────────────────────┐
 │ 6  APPLICATIONS (SaaS)  RSAM and tremor dashboards, event detection, assessments, notices,      │
 │                         public portal, research apps. Consume products and streams only.        │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 5  DATA SERVICES        ingest, event bus, archive, realtime distribution (SeedLink), query       │
 │                         (FDSNWS, API). Store, move and serve streams. Do not know about hardware. │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 4  STREAMS              the logical, named measurements (FDSN SID), their metadata and epochs,    │
 │                         and their quality: complete, on time, correctly timed, correctly described │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 3  ACQUISITION          getting data off devices into the platform: drivers, Scream!, gateways,   │
 │                         edge buffers. The ONLY layer that knows vendor formats (GCF, Scream).     │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 2  CONNECTIVITY         links and paths: radio, cellular, VSAT, fibre, repeaters, observatory LAN,│
 │                         WAN between regions. Moves bytes. Does not know what the bytes are.       │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 1  FIELD INFRASTRUCTURE sites, enclosures, power (solar, battery), sensors, digitizers, GNSS      │
 │                         clocks, edge computers. Physical things that exist and wear out.         │
 └───────────────────────────────────────────────────────────────────────────────────────────────┘
   Cross-cutting, below or beside everything: SUBSTRATE (Kubernetes, storage, servers, office power) and
   FOUNDATION (identity, authorization, audit, resource registry). Both have their own health and owners.
```

Two rules make the layering clean:

1. **A layer depends only on the contract of the layer directly below it.** Applications never read Scream!
   or talk to a gateway. They read streams and products. Data services never parse GCF. Acquisition never decides
   alert levels.
2. **A vendor format never crosses upward out of layer 3.** GCF blocks enter the gateway and miniSEED 3
   records with FDSN SIDs leave it. Replacing one digitiser make with another changes layer 3 only.

## A layer is a role, not a kind of software

A component's layer is decided by its **role in the data path**, not by whether it is software or hardware. Scream! is
a program running on a PC, but it is not an application in layer 6:

- **Applications consume the platform.** They read streams and products and produce decisions. The platform
  depends on nothing in layer 6.
- **Scream! feeds the platform.** It is a vendor data concentrator. It receives GCF from the digitizers and serves it
  to whoever connects. It sits upstream of every stream, so if it stops, every stream it carries stops. That is the
  behaviour of an acquisition component.

The same logic places other software. A digitizer's firmware is layer 1, part of the equipment. A radio modem's
routing software is layer 2. Our gateway is layer 3. A cloud works the same way: a hypervisor is software, yet it
belongs to the infrastructure layer.

Scream! is modelled with two resources, so the two kinds of failure stay apart:

| Resource | Layer | Fails when |
|---|---|---|
| `acquisitionServers/scream-obs1` (kind `scream`, address, version, which digitizers it receives) | 3 Acquisition | Scream! is not running, refuses connections, or loses blocks |
| `equipment/pc-acq-01` (the PC it runs on, installed in a room at the observatory) | 1 Field infrastructure | The PC loses power, its disk fills, or it fails |

Scream! also has a GUI that staff use to view waveforms. That use is outside the platform. It is not part of the data
path, and it does not change Scream's layer.

If the digitizers later send data directly (for example over SeedLink from a newer digitizer), Scream! is
removed from layer 3 and nothing above it changes. That is the test of a clean layer boundary.

## What each layer provides, measures and owns

| Layer | Provides upward (its contract) | Health signals it measures | How the platform manages it | Owner |
|---|---|---|---|---|
| 1 Field infrastructure | Powered, installed, working equipment at known positions, with response and clock | Battery voltage, charge current, enclosure temperature, sensor mass position, digitizer state, GNSS lock (from state-of-health streams and GCF status blocks) | **Record** (inventory, installations, calibrations), **observe** (SOH), **act** where hardware allows (remote power cycle, config through drivers), and **work orders** for people | Field engineering |
| 2 Connectivity | A path that delivers bytes from a station to the region, and between regions | Link up or down, RSSI and SNR, loss, latency, throughput, per-hop reachability | **Topology** (Link and Route resources), active **probes**, link telemetry from radios and modems, and capacity budgets (Placement) | Network team |
| 3 Acquisition | Every sample a device produced, decoded correctly and converted into stream records, buffered until the platform accepts it | Scream! connection, sequence gaps, recovery count, decode errors, unmapped streams, buffer backlog, upload errors | Fleet: desired config, releases, rollouts, restarts | Platform edge team |
| 4 Streams | Named streams that are complete, on time, correctly timed and correctly described | Completeness, latency, gaps, timing quality, metadata match (rate, codes), signal QC (flatline, clipping, noise level) | Stream registry (declared spec, observed status), metadata epochs, QC rules | Data operations (network operators) |
| 5 Data services | Durable storage, realtime fan-out, queries with stated availability | Ingest error rate, event bus lag, archive write latency, SeedLink clients, query latency and errors | Kubernetes operators, SLOs, GitOps | Platform team |
| 6 Applications | Products and decisions: RSAM, events, assessments, notices | App errors, product freshness, processing lag, wrong-output checks against known data | App runtime, manifests, catalog (section "Building SaaS on top") | App owners, observatory analysts |

"Manage" means different things at each layer. A cloud can always act on its hardware. This platform can act
fully on layers 3 to 6, and only partly on layers 1 and 2. There it records what exists, observes its health, acts
through drivers when the hardware allows, and otherwise raises a work order for a person. That limit is
deliberate. The model must never pretend it can reconcile a broken battery.

## How a fault is located

### 1. Every resource reports status with a cause

Every resource in the registry has status conditions ([platform-model.md](platform-model.md)). A condition that is false because of
something below it **names the cause** instead of reporting its own failure:

```yaml
kind: Stream            # layer 4
metadata: { name: .../networks/xx/stations/stn01/streams/00-hhz }
status:
  conditions:
    - type: Flowing
      status: "False"
      reason: UpstreamUnavailable
      cause: //telemetry-net.openkaldera.org/projects/observatory-ops/locations/id-obs1/links/rpt-delta-stn01
      layer: connectivity
      since: 2026-11-27T04:10:00Z
```

The dependency graph comes from the resource model itself, not from a hand-drawn diagram:

```
Application ─reads→ Stream ─acquiredBy→ Gateway / Agent ─connectsTo→ Scream! server
                      │                                         │
                      └─producedBy→ Equipment ─installedAt→ Platform ─reachedBy→ Route → Link → Link
```

A diagnosis service walks this graph from the symptom downward and reports the **lowest unhealthy resource**
as the root cause. That is the "spot which layer" answer, computed rather than guessed. Everything above the
root cause is marked as an *impacted* resource, not as a failure of its own. One repeater going down then shows
as one connectivity incident with twelve impacted stations, not as twelve station alarms.

### 2. Per-hop accounting on the data path

Status conditions say what is down. Per-hop accounting says **where the data was lost**. Every hop on the
data path publishes, per stream, its watermark (the end time of the latest sample it has) and a count of samples per
minute:

```
 digitizer ─radio─▶ Scream! ──▶ gateway (received) ──▶ gateway (buffered) ──▶ ingest ──▶ event bus ──▶ archive ──▶ app
                     hop A        hop B                  hop C                  hop D      hop E          hop F       hop G
```

Comparing neighbouring hops places a loss or a delay exactly:

| What the hops show | Where the fault is | Layer |
|---|---|---|
| Scream! sequence is continuous but a stream's samples have a time gap, at the gateway already | Before Scream!: the station or its link | 1 or 2. See the blast-radius rules below. |
| Gaps in Scream! sequence numbers at the gateway, recovered by resend | Between Scream! and the gateway; self-healed | 3. Counted, not alarmed, unless it is unrecoverable. |
| Received by the gateway but not buffered | Decode error, unmapped stream, or disk | 3 |
| Buffered, but the backlog grows and ingest has not accepted it | Gateway to platform path, or ingest | 2 (office LAN or WAN) or 5. The upload error code tells which. |
| Accepted by ingest, missing in the archive or late in realtime | Event bus or archiver | 5 |
| Present and on time in the archive, but the app is stale or wrong | The application | 6 |

### 3. Blast radius separates station from link from platform

When a stream stops, look at which other streams stopped at the same moment:

| What stopped together | Most likely cause | Layer |
|---|---|---|
| One channel of a station, the other channels fine | Sensor, digitizer channel, or a mapping change | 1 (or 4 if the metadata changed) |
| All channels of one station, SOH shows the battery falling before the stop | Power | 1 |
| All channels of one station, last SOH normal, link RSSI falling | Its link | 2 |
| All stations behind one repeater | The repeater or its link | 2 (or 1 for the repeater's power) |
| Every station of one Scream! server | Scream!, the gateway, or the observatory LAN | 3 |
| Every station in the region, while the canary stream (below) also stops | The platform | 5 or substrate |
| Data is fine everywhere, but one application is wrong | That application | 6 |

The Route resources (layer 2) and Installations (layer 1) give the "behind one repeater" and "same power system"
groupings automatically.

**Link probes name the failed hop.** A registry Link may carry a `probe`: a TCP target beyond the link (usually the
far radio's management port) and an optional SNMP v2c agent for signal levels (RSSI, SNR). Probe addresses are shown
only to callers allowed to read precise locations. The gateways sit at the office where every route ends, so they
probe (`edge/internal/linkprobe`): every 10 s with a 3 s timeout, keeping the last 30 results; a link is up when any
of the last 3 succeeded, and loss is counted over the 30. The SNMP community comes from `GATEWAY_SNMP_COMMUNITY` on
the gateway host, never from the registry. Results travel in each gateway's status report (`links`). The health
service counts a link down only when every gateway that probes it fails. For silent stations, the failing link with
the most stations behind it is the root cause, links beyond it and the stations behind them are impacted (their root
cause is `link/<id>`), and these come before post incidents. A failing probe while every station behind the link
still delivers is its own incident without impacts: a backup path carries the data, or the probe target is wrong.
Probes are TCP only; a radio with no TCP service needs a small device behind it as the target.

**The network map shows whether data moves.** In Network & sites, a link moves only while data from a station behind it
arrives: the station reports, or one of its streams reached a gateway in the last 30 seconds. An answering probe alone
is not enough. Green moves normally; amber that moves is a link with 5% loss or more, or a failing probe while data
still arrives; dotted amber with a pause sign means no data arrives; red with a cross means the probe fails. A link
nothing current is known about stays grey. The **Data flow** list beside the map names the stations affected and what
to check, and lists a shared cause once.

### 4. A canary stream separates field faults from platform faults

Each gateway produces a synthetic **canary stream** (for example `FDSN:XX_GWA01__L_O_G`) at a low rate. It enters at
the gateway and goes through every platform hop to the archive and realtime server. Its data is known in advance, so it
can be checked exactly.

- If the canary is healthy and a station's streams are not, the fault is in layers 1 to 3 on the field side.
- If the canary fails too, the fault is in the platform, between the gateway and the consumer.

Applications get the same treatment: each app has a synthetic input with a known expected output, checked
continuously.

### 5. Quality faults are not delivery faults

A stream can arrive complete and on time and still be wrong: flatlined, clipped, noisy, or timed by an unlocked
clock. The stream layer runs quality checks (noise level against the station's baseline, flatline and clipping
detectors, GNSS lock from status blocks), and attributes the result to the **equipment** (layer 1), not to delivery.
A sensor fault is a field problem even though the data arrived perfectly.

In the current build the health service reads the qc service's flags ([noise-qc.md](../seismology/noise-qc.md)). A QC
fault on a stream whose data arrives becomes a field-layer incident: on the station for GPS lock, on the channel for
flatline, dead or persistent clipping. A critically low battery on a station still delivering is a station incident
("will stop when it runs out"); on a station already silent it is added to that incident's evidence. A stopped stream
keeps its existing root cause. Warnings and information go on the stream's `quality` list for the console, not into
incidents.

## Building SaaS on top

Applications are tenants of the platform, exactly as a SaaS product is a tenant of a public cloud.

- **They consume contracts only**: streams (realtime and archive), products (datasets), events, and the resource
  registry, all through the API and the SDKs (Python, Go, R, TypeScript). There is no path from an application to a
  gateway, to Scream!, or to the event bus internals.
- **They declare their dependencies** in a manifest. The declared inputs make the application part of the dependency
  graph, so when an input stream stops, the application shows "impacted by" that stream rather than failing on its own:

  ```yaml
  apiVersion: services.openkaldera.org/v1
  kind: Application
  metadata: { name: projects/observatory-ops/locations/id-obs1/applications/rsam }
  spec:
    image: registry.local/apps/rsam:1.0.0
    inputs:
      streams: { selector: { volcano: "999999", channel: "HHZ" } }   # every vertical broadband at Volcano 1
    outputs:
      streams: [ { derivedFrom: input, suffix: rsam-1m } ]
    freshness: 2m                                                        # its own SLO
  ```

- **The platform runs them**: compute, identity, scoped data access, storage, logs and metrics, and scaling. They are
  deployed by the ResearchService operator (see Compute in [platform-model.md](platform-model.md)).
- **They are multi-tenant by project**: the same RSAM app serves one observatory for Volcano 1 and the national centre for every
  volcano, with access decided by role bindings ([auth.md](auth.md)).

Examples of the first applications: RSAM and SSAM, tremor and event-rate dashboards, automatic event detection and
picking, the activity assessment workflow, VONA and CAP notice issuing, and the public status portal.

## How this keeps development clean

| Layer | Code (target layout) | Tested against | Fake used in tests |
|---|---|---|---|
| 1 Field infrastructure | `platform/field`, `platform/inventory` | Recorded installations, imported SeisComP inventory | — |
| 2 Connectivity | `platform/telemetry-net`, probes in `edge/` | Link telemetry samples | Simulated links with loss and delay |
| 3 Acquisition | `edge/internal/scream`, `edge/internal/gateway`, `shared/gcf` | ObsPy GCF vectors, a real Scream! capture | `screamsim` (a Scream! server with injected faults) |
| 4 Streams | `platform/streams`, `shared/mseed3` | libmseed vectors, StationXML validation | Recorded streams |
| 5 Data services | `platform/cmd/ingest`, `platform/cmd/wavearchive`, realtime | The e2e suite with failure drills | A simulated gateway |
| 6 Applications | `services/<app>` | A known input with its expected output | Recorded streams through the SDK |

Each layer's contract lives in `contracts/`. A layer is developed and tested against a fake of the layer below,
so a change in one layer is proven correct before it meets the others. The owners in the first table are also the
on-call targets: the diagnosis output names a layer, and the layer names a team.

## What this changes in the current build

- The gateway publishes per-stream watermarks and counts (hops B and C) in its status endpoint, and its own
  conditions name their cause (Scream! unreachable, platform unreachable).
- Ingest and the archiver publish the same per-stream watermarks (hops D to F), so the hops can be compared.
- The gateway produces the canary stream.
- A `health` service in the platform builds the dependency graph from the registry, collects conditions and
  watermarks, and computes the root cause. It is built after the waveform path, with the console showing its
  output per layer.
