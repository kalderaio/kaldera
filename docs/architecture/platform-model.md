# Platform model: layers, resources and standards

This document defines kaldera from first principles as a cloud platform for volcano monitoring. Its
structure follows OpenStack, AWS and Google Cloud: a resource hierarchy, a uniform resource model, a
control plane separated from a data plane, and a catalog of services. Its content follows the standards
of the seismology, geodesy and volcano observatory communities.

Read it in this order: section 1 (the core idea), section 3 (the layers), section 4 (the meta-model), then
section 5 (the resources). Section 6 covers interoperability and section 7 lists what is proven and what is
still research. Identity is in [auth.md](auth.md), and how sites keep working when cut off in
[federation.md](federation.md).

## 1. The core idea

A public cloud turns physical servers, disks and switches into virtual resources: instances, volumes,
networks. A user asks for a 4-CPU instance. The user never picks a rack. The platform places the
instance, keeps it running, meters it, and moves it when the hardware fails.

Kaldera does the same for monitoring infrastructure:

| Cloud | kaldera |
|---|---|
| Physical host, disk, NIC | Field equipment: seismometer, digitizer, GNSS receiver, tiltmeter, gas sensor, camera, radio, battery, solar panel, edge computer |
| Rack, data centre | Platform (station enclosure, borehole, mast, fibre cable) at a Site |
| Instance, volume (the virtual resource users consume) | **Stream**: a logical, named measurement, for example vertical ground velocity at STN01, 100 Hz |
| Instance type / flavor | Sensing profile: sample rate, band, gain, precision |
| Scheduler and Placement | Capacity check on a platform: power budget, uplink bandwidth, ADC channels, storage |
| VPC, subnets, routes | Telemetry network: radio, cellular, satellite and fibre links, repeaters, gateways |
| Machine image, Greengrass component | Agent release, driver, edge detector model |
| Object storage, archive tiers | Waveform, telemetry, media and raster archives with retention policies |
| Managed services (Lambda, SageMaker) | Pipelines, research services, ML models, forecasting runs |
| Vertical SaaS on top | Volcanology: event catalogue, activity assessment, alert levels, notices (VONA, CAP), forecasts |

**The virtualization line is the Stream.** A researcher or an analyst asks for "tilt on the north flank of
Volcano 1, 1 sample per second". They never name a serial number. When a technician swaps a failed tiltmeter,
the Stream keeps its name, its history and its subscribers. Only its epoch changes: which equipment, which
calibration, which response. FDSN StationXML already works this way with channel epochs. kaldera makes
it the organizing rule of the whole platform.

Three differences from a public cloud shape the rest of the design:

1. **Physical capacity is slow.** A cloud adds a server in minutes. A volcano station takes a field team,
   a permit, a weather window, and sometimes a helicopter. Provisioning physical capacity is a **work
   order** carried out by people. The platform plans it and records it. It cannot reconcile it.
2. **Facts and intent are different things.** Software configuration is desired state, and a controller
   can reconcile it. A seismometer placed in a borehole on 3 March is a fact, and no controller can undo it.
   The model keeps the two apart (section 4.2).
3. **The platform must keep working when it is cut off.** An eruption is the moment links fail, power
   fails and the central site may be unreachable. Each observatory runs as an independent cell, and each
   station runs autonomously from its last known desired state ([federation.md](federation.md#edge-and-cell-autonomy)).

## 2. Design principles

These come from cloud practice. Each one has a named source.

| # | Principle | Source |
|---|---|---|
| P1 | Every object is a **resource** with one envelope, one naming scheme and the same standard methods. | Kubernetes Resource Model (KRM); Google AIP-121, AIP-122 |
| P2 | Resources form one **containment hierarchy**. Ownership, policy and quota inherit down it. | Google Cloud resource hierarchy; AWS Organizations; OpenStack Keystone domains and projects |
| P3 | Declared resources have **spec and status**. Controllers reconcile status toward spec and report conditions. | Kubernetes API conventions; AWS IoT device shadow |
| P4 | **Control plane and data plane are separate.** The data plane keeps running when the control plane is down. | AWS static stability (Amazon Builders' Library) |
| P5 | **Cells**: each observatory region is a complete, independent copy of the platform. A failure stays in its cell. | AWS cell-based architecture; OpenStack Nova cells v2 |
| P6 | **Edge autonomy**: a station acts on cached desired state and local policy with no link to the cloud. | AWS Greengrass and Outposts; KubeEdge |
| P7 | **Capacity is modeled**: providers have inventories and traits, and consumers hold allocations. | OpenStack Placement |
| P8 | **Physical history is bitemporal and append-only.** We record when a fact was true and when we learned it. | SQL:2011 temporal tables; StationXML epochs; GeoNet delta |
| P9 | **Provenance is a first-class graph.** Every notice can be traced back to raw samples and the equipment that produced them. | W3C PROV-O; OpenLineage |
| P10 | **Standards are projections.** StationXML, SensorThings, QuakeML, STAC and VONA are generated from the one model, never stored as separate sources of truth. | FDSN, OGC, ICAO practice |
| P11 | **Authorization follows relationships** in the hierarchy, not lists of station codes. | Google Zanzibar; OpenFGA |
| P12 | **Every change is an event** with a standard envelope, and the audit trail is built from those events. | CloudEvents 1.0; AWS CloudTrail; GCP Cloud Audit Logs |

## 3. Architecture layers

```
 L7  Experience      Console · Field app (offline) · Public portal · CLI · SDKs (Go, Python, R, TS) · API gateway
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L6  Volcanology     volcanoes · eventcatalog · observations · assessment · notices · forecasting
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L5  Compute         workflows · services (ResearchService) · models (ML registry) · deployments (cloud + edge)
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L4  Data            streams · ingest · archive · query · catalog · quality · lineage · subscriptions
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L3  Field infra     inventory · field (sites, platforms, installations) · placement · telemetry-net · fleet
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L2  Foundation      iam · resourcemanager · authz · audit · eventbus · pki · quota
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L1  Substrate       Kubernetes (Cluster API) · Kafka · NATS JetStream · PostgreSQL · ClickHouse · Ceph · Iceberg
                     · Keycloak · OpenBao · OpenTelemetry · Argo   (adopted open-source software)
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L0  Physical        Field: equipment, platforms, sites, links, power.   Office: servers, storage, network, UPS.
```

For operations and fault isolation, L3 is split into three layers with separate contracts, health signals and
owners: field infrastructure, connectivity and acquisition. See [fault-isolation.md](fault-isolation.md).

Rules for the layers:

- A layer calls only the layers below it, and the foundation (L2) at any time. L6 never talks to `fleet` directly. It
  asks `streams` or `query`.
- L1 is adopted open-source software. We build L2 to L7. L2 wraps L1 where a product exists:
  `iam` wraps Keycloak, `authz` wraps OpenFGA, `pki` wraps OpenBao.
- L3 is the part no cloud vendor has. It is the main reason this platform exists, together with L6.
- Every service in L2 to L6 owns its resources and its database. No service reads another service's tables.

### 3.1 Planes

Each service belongs to one plane. This decides what may fail together.

| Plane | Services | Must survive |
|---|---|---|
| **Data plane** | ingest, archive, query, subscriptions, edge agent | Loss of every control-plane service. It uses cached metadata and locally verified tokens. |
| **Control plane** | resourcemanager, inventory, field, placement, telemetry-net, fleet, streams, catalog, workflows, models | Loss of the global plane. Each cell is self-contained. |
| **Decision plane** | eventcatalog, assessment, notices, forecasting | Loss of the global plane and of external links. A notice can be issued from inside a cut-off cell. |
| **Global plane** | identity federation, reference catalogs, cross-cell catalog and query federation | Nothing depends on it in real time. |

The data plane already follows this rule today. Ingest and dataapi verify signed tokens locally.

Regions, zones and cells are described in [federation.md](federation.md).

## 4. The meta-model

This section defines what every resource has in common. Sections 5 and later only list each resource's own fields.

### 4.1 The resource envelope

Every resource uses the KRM envelope with AIP naming:

```yaml
apiVersion: field.openkaldera.org/v1          # <service>.openkaldera.org/<version>
kind: Platform
metadata:
  name: projects/volcano1/locations/id-obs1/platforms/stn01   # full relative name (AIP-122), unique, immutable
  uid: 0193a6f2-6c1e-7b4e-9a51-2f0c3d8e7a10                # UUIDv7, never reused
  displayName: Crater rim station enclosure
  labels: { volcano: "999999", flank: north, power: solar }  # for selection; not for authorization
  annotations: { openkaldera.org/notes: "rebuilt after 2023 PDC" }
  classification: restricted          # public | internal | restricted (see auth.md)
  externalIds:                        # identifiers from other systems; looked up via :lookup
    wovodat: "ST-1182"
  etag: "W/\"17\""                    # optimistic concurrency (AIP-154)
  generation: 17                      # increments when spec changes
  createTime: 2026-11-27T02:10:00Z
  updateTime: 2026-11-27T02:10:00Z
  deleteTime: null                    # soft delete (AIP-164); purge after the retention period
spec:   {}                            # what someone declared
status:                               # what the platform observed
  observedGeneration: 17
  conditions:
    - type: Connected
      status: "True"
      reason: HeartbeatReceived
      lastTransitionTime: 2026-11-27T02:09:41Z
```

Standard methods for every resource: `Get`, `List` (with filter, AIP-160, and pagination), `Create`,
`Update` (with field mask), `Delete`. Custom methods use a colon, for example `:install`, `:transition`, `:issue`.
Slow work returns a long-running `Operation` (AIP-151). The same resource can be read and written over REST (OpenAPI) or
gRPC (Protobuf). Both are generated from the definitions in `contracts/`.

### 4.2 Four kinds of resource

This is the key distinction that cloud models do not need and a monitoring platform does.

| Kind | Meaning | How it changes | Examples |
|---|---|---|---|
| **Reference** | Curated catalogs shared by everyone. | Edited by curators; versioned. | Volcano (GVP), EquipmentModel, ObservedProperty, AlertScheme, Unit |
| **Declared** | Intent. Has `spec` and `status`. A controller reconciles it. | Update `spec`; the controller converges. | Stream, AgentConfig, Rollout, Pipeline, ResearchService, Subscription, RetentionPolicy, WorkOrder |
| **Recorded** | Facts about the world. Bitemporal and append-only. | Never updated. A correction is a new record that `supersedes` the old one. | Installation, Connection, Calibration, Visit, ManualObservation, Assessment, Notice (once issued), Custody |
| **Derived** | Computed from the others. Read-only, and can be rebuilt at any time. | Recomputed by the platform. | StreamEpoch, instrument Response, Route, QualityMetric, status of a Platform, StationXML document |

Some resources are a mix. A Platform is declared (its capacity nameplate and intended state). Its
siting history is recorded, and its health is derived. The rule is per field, and the API reference marks
each field with its kind.

### 4.3 Time: valid time and record time

Every recorded resource carries two time axes:

```yaml
validTime:  { start: 2025-03-03T05:00:00Z, end: null }   # when this was true in the world
recordTime: { start: 2025-03-05T09:12:00Z }               # when the platform learned it (set by the server)
supersedes: projects/volcano1/locations/id-obs1/installations/0192...   # optional: the record this corrects
```

This answers two different questions correctly:

- "What equipment produced this sample on 3 March?" uses valid time.
- "What did the duty volcanologist's response file say when they issued the notice on 4 March?" uses
  record time. That is the response before a calibration correction recorded on 5 March.

The second question matters for audits after a hazard decision. StationXML only has valid time (epochs).
Re-processing with corrected metadata produces a new product version that points to the metadata snapshot it used.

### 4.4 Names and identifiers

Every resource has three identifiers, each for a different reader:

| Identifier | For | Rules |
|---|---|---|
| `uid` | Machines, joins, event keys | UUIDv7. Never changes, never reused. |
| `name` | People and APIs | Hierarchical path (AIP-122). Segment IDs are lowercase `[a-z0-9-]`, up to 63 characters. Immutable while the resource exists. |
| `externalIds` | Other systems | FDSN Source Identifier, GVP volcano number, asset tags, serials, WOVOdat IDs, ICAO volcano codes. Looked up via `:lookup?scheme=fdsn&value=...`. |

A full resource name adds the service, for use across services and in audit records:

```
//field.openkaldera.org/projects/volcano1/locations/id-obs1/platforms/stn01
```

FDSN codes are uppercase and short. Resource IDs are their lowercase forms, and the exact FDSN code is
kept as an external identifier. The FDSN Source Identifier (SID) of a stream, for example
`FDSN:XX_STN01_00_H_H_Z`, is derived from its network, station and stream names. It is not typed in.

A rename changes `displayName` only. A changed code (a new FDSN station code, for example) is a new resource,
linked to the old one with a `replaces` reference.

### 4.5 Relations

Three kinds of relation, with different rules:

1. **Containment** (the `parent` in the name). Exactly one parent. It decides the name, the owner, policy
   inheritance and cascading deletion.
2. **Reference** (a typed field holding another resource's name, for example `spec.equipmentModel`).
   Checked on write. A deletion is refused while live references exist, unless the reference is marked weak.
3. **Temporal binding** (a recorded resource with a valid-time interval, for example an Installation).
   Used for every physical relationship that changes over time: equipment in a position, a platform at a site,
   a sensor wired to a digitizer, a station published in a network.

### 4.6 Events

Every create, update, transition and delete emits a CloudEvent:

```json
{
  "specversion": "1.0",
  "type": "org.openkaldera.field.v1.installation.recorded",
  "source": "//field.openkaldera.org/projects/volcano1/locations/id-obs1",
  "subject": "installations/0193a6f2-...",
  "id": "0193a6f3-...",
  "time": "2026-11-27T02:10:00Z",
  "kalderaactor": "//iam.openkaldera.org/users/ani.w",
  "dataschema": "https://schemas.openkaldera.org/field/v1/installation.json",
  "data": { }
}
```

The audit service builds the audit trail from these events. Controllers and projections subscribe to them.
Events go over Kafka inside a region. Stations reach the platform over HTTPS ([agent.md](../edge/agent.md)).

## 5. Core resources

Names below are relative to `projects/{project}/locations/{region}/` unless they start with `/`.
"Kind" is the kind from section 4.2: Ref, Decl, Rec or Der.

### 5.1 Foundation (L2): tenancy and identity

```
/organizations/{org}                      an agency or institution (a national volcano agency, a university, a partner observatory)
  /folders/{folder}                       optional grouping (by region of the country, by programme)
    /projects/{project}                   the unit of ownership, policy, quota and accounting
/locations/{region}                       a region (cell); zones are listed under it
```

| Resource | Kind | Purpose | Cloud analog |
|---|---|---|---|
| Organization | Decl | Top of the hierarchy. Holds org-wide policy, data licences and identity federation. | GCP Organization; AWS Organizations root; Keystone domain |
| Folder | Decl | Optional grouping of projects. | GCP Folder; AWS OU |
| Project | Decl | Owns resources. Policy, quota and audit are scoped to it. A project is either *operational* (monitoring one or more volcanoes) or *research* (a campaign or a study). | GCP Project; AWS account; Keystone project |
| Location (Region, Zone) | Ref | Where resources run. | Region, AZ |
| User, Group | Decl | People. Federated from Keycloak (OIDC). | IAM users and groups |
| ServiceAccount | Decl | A workload: a pipeline, a research service, a partner system. | Service account; IAM role |
| DeviceIdentity | Decl | The X.509 identity of an edge computer, bound to an Equipment record. Optionally a SPIFFE ID. | IoT thing certificate |
| RoleBinding | Decl | Grants a role to a principal on a resource. Inherits down containment. | IAM policy binding |
| DataPolicy | Decl | Licence, embargo, citation (DOI), classification defaults, and sharing rules for streams and datasets. | Lake Formation data permissions; Dataplex policy |
| Quota | Decl | Limits per project: storage, compute, streams, bulk uplink budget. | Service quotas |

### 5.2 Field infrastructure (L3): the physical world

This is the IaaS of sensing. It answers: what equipment exists, where is it, what is it wired to, and what
can each platform carry.

```
/equipmentModels/{model}                           Ref   manufacturer, model, kind, capabilities, nominal response
equipment/{assetTag}                               Decl  one serialized physical unit
  calibrations/{id}                                Rec   versioned calibration, valid-time
sites/{site}                                       Decl  a place on the ground (field site, facility, room, depot)
platforms/{platform}                               Decl  the host for equipment (enclosure, borehole, mast, fibre, satellite)
  positions/{position}                             Decl  a slot on the platform: offset, depth, orientation
installations/{id}                                 Rec   binds equipment→position, platform→site, over valid time
connections/{id}                                   Rec   equipment→equipment: signal, power, data, over valid time
visits/{id}                                        Rec   a field visit with its actions, photos and notes
workOrders/{id}                                    Decl  planned physical work: install, swap, service, recover
links/{id}                                         Decl  a telemetry link: radio, cellular, satellite, fibre
routes/{id}                                        Der   the computed path from a platform to its region's ingest
```

| Resource | Purpose and key fields | Cloud analog |
|---|---|---|
| **EquipmentModel** | `manufacturer`, `model`, `kind` (seismometer, digitizer, gnss-receiver, tiltmeter, gas-analyser, camera, radar, das-interrogator, radio, battery, solar, edge-computer, enclosure), `capabilities` (bands, sample rates, ports), `powerDrawW`, `nominalResponse` (link to the Nominal Response Library, NRL). | Hardware type; Ironic node driver |
| **Equipment** | `equipmentModel`, `serial`, `assetTag`, `firmware`, `ownership`. `status.lifecycle`: `ordered → available → deployed → in-repair → retired`, plus `lost` and `destroyed` (with a link to the volcanic event that destroyed it). | Ironic node; asset record |
| **Calibration** | Measured response or sensitivity for one unit, with valid time, method and certificate. The response of a stream epoch uses the latest calibration valid at that time. | — |
| **Site** | A place: `geometry` (GeoJSON in WGS 84, point or polygon), `elevationM`, a descriptive `kind` (office, post, station, repeater, room, depot), `roles` that decide what it does (operations-centre, data-centre, staffed-post, visual-observation, instrument-host, telemetry-hub, edge-compute, depot, shelter), optional `parent` site (building → room), `monitors` relations to volcanoes, access notes, land permit, hazard exposure. The observatory as an institution is an organizational unit, not a Site. | Data centre, availability zone (physically) |
| **Platform** | The thing that hosts equipment (SOSA `Platform`): `kind` (vault, borehole, mast, enclosure, fibre-cable, vehicle, uas, satellite, ground-radar-mount), `capacity` (section 5.3), `traits`. A satellite is a Platform with no Site, so remote sensing fits the same model. | Hypervisor host |
| **Position** | A slot on a platform: `offsetM` (east, north, up from the platform origin), `depthM`, `azimuthDeg`, `dipDeg`. Usually maps to an FDSN location code. | — |
| **Installation** | Recorded binding with valid time. `subject` (Equipment or Platform), `target` (Position or Site), `installedBy`, `visit`. Storage of a spare is an Installation into a depot Site. | Instance-to-host placement record |
| **Connection** | Recorded binding with valid time between two pieces of equipment: `from` equipment and port, `to` equipment and port, `kind` (signal, power, data). Gives the signal chain sensor → digitizer → edge computer, and the response chain. | Port binding (Neutron) |
| **Visit** | A field visit: crew, time window, actions, photos (registry attachments), offline client ID for idempotent sync. Actions are the Installations, Connections and Calibrations recorded during the visit. | — |
| **WorkOrder** | Declared physical work. `spec`: intent (install a camera at `stn01`, swap battery). `status`: scheduled, in progress, done, cancelled, with the Visit that fulfilled it. This is how "provisioning" works when a person has to climb the volcano. | Provisioning request; Ironic deploy |
| **Link** | A telemetry path: `kind`, `endpoints` (two platforms, or a platform and a region ingress), `capacityKbps`, `latencyMs`, `costClass` (satellite is metered), `status` (up, degraded, down) from probes. | Neutron network and port; VPC link |
| **Route** | Derived path from a platform to ingest through repeaters and links. Used for root-cause analysis: when a repeater fails, the console shows one cause, not twelve dead stations. | Route table |

Every place an observatory uses is a Site, so one model fits every layout: a large office that is operations
centre, data centre and edge-compute host with posts on the flanks, a small observatory whose one post does
everything, or stations reporting straight to a regional office. A new layout is new Sites with the right roles, with
no code change. Roles have effects: a `telemetry-hub` site on a station's link path is a hub the station depends on,
so the health service reports one incident at a silent post instead of an alarm per station behind it; a manual
observation's `observed_from_site_id` must be a site with the `visual-observation` or `staffed-post` role. Rooms are
child Sites of their building (`parent`), with a floor plan.

In the registry today, links are added, changed and removed with `POST /v1/links`, `PATCH /v1/links/{id}` and
`DELETE /v1/links/{id}`. A link joins two different places, neither a room nor retired; the same kind between the
same two places is refused, so a second link of another kind is a backup path. The optional probe is host:port, and
`"probe": null` in a patch removes it. Removing a link needs a reason; its history stays in the change log.

A place is retired rather than deleted: `POST /v1/sites/{id}/retire` with a reason sets `retired_at` and
`retired_reason`, retires its rooms and removes its links, and keeps its instruments, log, files, surveys and
readings. It is refused while equipment there or in its rooms is installed or in repair. A retired place takes no
new links, rooms, instruments or equipment, and leaves the map and the default lists. `POST /v1/sites/{id}/restore`
brings it back with the rooms retired with it, but not its links. `DELETE /v1/sites/{id}` is only for a place
registered by mistake, with nothing recorded against it beyond its creation and edits.

**Work log.** A place's log holds work records (kinds `visit`, `maintenance`, `note`) beside the system's own entries
in the same hash-chained change log; the console shows them as Maintenance & visits and History. A work record may
say `work_type` (inspection, repair, replacement, calibration, cleaning, renovation, installation, other),
`concerns` (an instrument, room or piece of equipment of that place, checked by the registry), `performed_at` (not
in the future) and `performed_by`, and carries its files. A record is never edited: a correction is a new record
with `corrects` naming the old one, and a withdrawal is an entry of kind `withdrawn` whose summary is the reason.
Only visits, maintenance and notes can be corrected, on the same object, once; a chain continues from its latest
record. Work can also be recorded on an asset. The record stores `site_id`, where the asset was then, so a place's
log includes work on equipment that was there, and an asset's log includes place records that name it.

### 5.3 Placement: capacity on a platform

Each Platform is a **resource provider** in the OpenStack Placement sense.

```yaml
kind: Platform
spec:
  capacity:                          # declared nameplate
    energyWhPerDay: 380              # from solar and battery sizing
    uplinkKbps: 256                  # sum of routes, cheapest first
    adcChannels: 6
    serialPorts: 2
    storageGB: 512
  traits: [GNSS_TIMING, SOLAR, LINK_RADIO, LINK_CELLULAR, HEATED_ENCLOSURE]
status:
  capacity:                          # measured: battery health, link quality, free disk
    energyWhPerDay: 310
    uplinkKbps: 190
  allocations:                       # what declared streams and agents consume
    - consumer: networks/xx/stations/stn01/streams/00-hhz
      energyWhPerDay: 0              # shares the digitizer's draw
      uplinkKbps: 9.6
      adcChannels: 1
    - consumer: streams/cam-north-hd
      energyWhPerDay: 96
      uplinkKbps: 2000               # cannot be met; see admission below
```

- **Admission.** Creating or changing a Stream runs a placement check. If the platform cannot carry the stream,
  the API returns the shortfall: "needs 2,000 kbps, 190 kbps free; needs a camera; needs 96 Wh/day, 40 free". It can
  draft a WorkOrder. This is the cloud scheduler, applied to a solar-powered box on a volcano.
- **Priority classes.** Each stream has a `priorityClass`: `critical` (seismic, tilt, state of health),
  `standard` (gas, weather, GNSS), `bulk` (video, high-rate DAS, full-resolution images). It works like Kubernetes PriorityClass.
- **Degradation policy.** When measured capacity drops (a cloudy week, a damaged antenna), the edge agent
  sheds load in reverse priority order. It throttles bulk streams first, then decimates standard streams, and it keeps critical streams.
  The policy is declared in the cloud and executed at the edge, with or without a link.

### 5.4 Fleet (L3): software on the edge

```
agents/{agent}                Decl+Der  the agent on one edge computer; spec = desired config, status = reported
agentConfigs/{id}             Decl      versioned config: drivers, stream mapping, buffer, degradation policy
releases/{id}                 Ref       a signed agent or OS image (TUF metadata), with SBOM
rollouts/{id}                 Decl      staged rollout of a release over rings, with automatic halt
commands/{id}                 Decl      a one-off job: reboot, resend a range, capture a clip
```

The `spec` and `status` of an Agent work like the AWS IoT device shadow: desired and reported, with a version.
The current device service (`platform/cmd/device`) already does this. Agent updates are in [fleet.md](../edge/fleet.md).

### 5.5 Data (L4): the virtual resources users consume

```
networks/{net}                                 Decl  FDSN network (code, operator, DOI, DataPolicy)
  stations/{sta}                               Decl  logical FDSN station: published code and identity
    streams/{loc}-{chan}                       Decl  logical stream, FDSN SID derived
      epochs/{n}                               Der   computed from installations, connections, calibrations
arrays/{id}                                    Decl  a group of streams with geometry: seismic array, DAS fibre
streams/{id}                                   Decl  streams that do not fit FDSN naming (video, SO₂ camera, radar)
/observedProperties/{id}                       Ref   what is measured (I-ADOPT decomposition, UCUM unit)
archives/{id}                                  Decl  a storage target with tier and class
retentionPolicies/{id}                         Decl  how long, which tier, what is regenerable
datasets/{id}                                  Decl  a product collection (STAC Collection)
  items/{id}                                   Rec   one product (STAC Item): an interferogram, a catalogue, a clip
subscriptions/{id}                             Decl  a consumer's live feed: streams, filters, delivery
qualityMetrics                                 Der   availability, latency, gaps, noise PSD, timing quality
```

**Station is logical, Platform is physical.** The FDSN station `XX.STN01` is the published name that
appears in miniSEED headers, catalogues and papers. The platform `stn01` is the enclosure on the ground.
They usually match, but not always:

- When a pyroclastic flow destroys an enclosure and it is rebuilt 300 m away, the platform changes and the station
  code stays. Data users see one continuous station with a new epoch.
- One platform can host two FDSN stations from two agencies.
- A temporary campaign station has a station code but may move between platforms.

A Station records which platform it maps to over time with an Installation-like binding (`stationSitings`). A
Stream's epochs are **derived**: the platform resolves the chain station → platform → position → equipment →
connection → digitizer, and takes the calibration valid at each moment. The derived epoch holds the full
response. That is what StationXML exports and what deconvolution uses.

**Stream** (the central declared resource):

```yaml
apiVersion: streams.openkaldera.org/v1
kind: Stream
metadata:
  name: projects/volcano1/locations/id-obs1/networks/xx/stations/stn01/streams/00-hhz
  externalIds: { fdsn: "FDSN:XX_STN01_00_H_H_Z" }
spec:
  observedProperty: /observedProperties/ground-velocity
  orientation: { azimuthDeg: 0, dipDeg: -90 }
  sampleRateHz: 100
  dataClass: waveform              # waveform | telemetry | media | raster | event
  priorityClass: critical
  source: { position: platforms/stn01/positions/vault-pier, port: digitizer:1 }
  featureOfInterest: /volcanoes/999999
  dataPolicy: organizations/national-agency/dataPolicies/open-after-30d
status:
  conditions:
    - { type: Configured, status: "True" }   # the agent reports the driver mapping
    - { type: Flowing,    status: "True" }   # samples arrived in the last N periods
    - { type: Complete,   status: "False", reason: GapsLast24h }
    - { type: Calibrated, status: "True" }
  latencyP95Seconds: 4.2
  currentEpoch: epochs/7
```

#### Stream kinds

There are many kinds of stream. They all share the Stream contract: a name, an observed property, a feature
of interest, a source, a DataPolicy, and status conditions for flowing, complete and on time. They differ on two
axes: **how they are sampled** (which decides what "complete" means) and **what one value is** (which decides
the record format).

| Sampling | Meaning | "Complete" means | Examples |
|---|---|---|---|
| `regular` | Fixed sample rate | Every expected sample is present (count the samples) | Seismic and infrasound waveforms, tilt, DAS, RSAM |
| `irregular` | Values at varying times, with an expected cadence | No silence longer than the cadence allows | Weather, battery and state of health, gas analyser readings, manual readings |
| `segment` | One file or object per interval | Every expected segment is present | GNSS RINEX hourly files, camera images every minute, video clips, DOAS spectra, thermal frames, GBInSAR scans |
| `event` | Discrete occurrences, no cadence | Not defined. Liveness comes from a heartbeat instead. | Detections, triggers, picks, alarms |

| Kind (`spec.kind`) | Sampling | One value | Record format in transit | At rest | Read API |
|---|---|---|---|---|---|
| `waveform` | regular | integer counts (or float) | miniSEED 3 | object store (SDS layout), indexed | SeedLink, FDSNWS dataselect, Arrow Flight |
| `scalar` | regular or irregular | a number with a UCUM unit | Telemetry record (Protobuf or JSON), or miniSEED 3 when regular | ClickHouse (hot), Iceberg (archive) | SensorThings, OGC API EDR, SQL |
| `vector` | irregular | several numbers (for example a GNSS position with its covariance) | Telemetry record | ClickHouse, Iceberg | SensorThings, SQL |
| `log` | irregular | text | miniSEED 3 with text encoding (SEED channel `LOG`) | object store | FDSNWS dataselect |
| `spectrum` | segment | an array over frequency or wavelength (DOAS, PSD) | Segment object and metadata | object store, Zarr | data API |
| `image` | segment | a still image or raster frame (visual or thermal camera) | Segment object and metadata | object store | presigned URL, STAC |
| `video` | segment | a clip | Segment object and metadata, HLS for playback | object store | presigned URL |
| `raster` | segment | a coverage (InSAR, GBInSAR, DEM) | Segment object and metadata | Cloud-optimized GeoTIFF, Zarr v3 | STAC, OGC API Coverages |
| `file` | segment | an opaque file in a known format (RINEX, vendor files) | Segment object and metadata | object store, content-addressed | data API |
| `event` | event | a structured record (detection, pick, alarm) | Event record (CloudEvents) | PostgreSQL, Iceberg | FDSNWS event, data API |

Rules:

- Bytes of segments never pass through the event bus. A segment's bytes go to the object store, and the bus carries
  only its metadata record (stream, time range, size, SHA-256 and location). This keeps Kafka small and fast.
  Ingest's `POST /v1/segments:upload` checks the producer, that the stream is a segment kind and that the span is at
  most two intervals, hashes the body as it streams and refuses a mismatch with `X-Content-SHA256`. Bytes are stored
  at `segments/<sid>/<year>/<day>/<sha256>` (`SEGMENTS_BACKEND=s3`, bucket `kaldera-segments`, in production), so a
  resend stores nothing new; the record goes to `segment.meta.v1`, and a 200 means both happened. The projector
  indexes the records in ClickHouse `segment_index`, and the data API serves `GET /v1/segments` (a stream's files),
  `GET /v1/segments/content` (one file, only when the hash belongs to that stream) and
  `GET /v1/segments/completeness` (expected, present and missing intervals).
- A derived stream has a kind as well. RSAM is a `scalar` stream, `regular` at 1 per minute, derived from a waveform.
- The GCF status blocks of a digitizer become a `log` stream (`FDSN:XX_STN01__L_O_G`), so state-of-health text is
  archived and searchable like any other stream.
- Each kind has its own adapter in the acquisition layer and its own completeness check in the stream layer. The
  Stream contract above them stays the same.

Photos, videos, surveys and documents attached to registry objects (`POST /v1/attachments`) are stored by their
SHA-256, so a re-upload is stored once, with the uploader, time, type, size and the owning object's classification.
Each kind has an allowlist of types and a size limit: photo JPEG or PNG up to 25 MB, video MP4 up to 2 GB, survey CSV,
JSON, PDF or binary up to 500 MB, document PDF, text or CSV up to 100 MB. Photos lose their EXIF and location
metadata before they are hashed, so a photo of a station never reveals its coordinates. Video is refused until its
metadata can be removed too. Reading an attachment checks access to the object it belongs to.

### 5.6 Compute (L5)

```
pipelines/{id}                 Decl  a declared processing graph (detection, RSAM, SO₂ flux, InSAR stacking)
  runs/{id}                    Rec   one execution with inputs, outputs and versions (OpenLineage run)
services/{id}                  Decl  ResearchService: a researcher's container with declared reads and writes
/models/{id}                   Ref   an ML model; versions/{v} with model card, training data lineage, evaluation
deployments/{id}               Decl  a model or pipeline placed on cloud or on edge platforms (selector by traits)
```

- **Pipelines** run on Argo Workflows (batch) or Flink (streaming). Their outputs are Dataset items or new
  streams (for example an RSAM stream derived from `00-hhz`). Derived streams use the same Stream resource with
  `spec.derivedFrom` set.
- **Models** are registered like any other resource. A model version records its training data (as lineage), its
  evaluation set, and `intendedUse`. A model whose intended use is `decision-support` can feed an assessment, but it
  cannot change an alert level by itself (section 5.7).
- **Deployments to the edge** use the fleet service. A selector like `traits: [GPU_NPU]` or
  `labels: {volcano: "999999"}` chooses platforms. Typical edge uses: an event detector that triggers a full-resolution
  video clip upload, and on-board picking to save bandwidth.

### 5.7 Volcanology (L6): the domain

```
/volcanoes/{gvp}                                   Ref   global volcano record, keyed by GVP number
  features/{id}                                    Ref   crater, vent, dome, flank, lava flow, drainage
/alertSchemes/{id}                                 Ref   four-level, ground-colour-code, icao-aviation-colour
monitoredVolcanoes/{gvp}                           Decl  this project's working record for one volcano
  hazardMaps/{id}                                  Rec   an issued hazard zone map (KRB), with version and validity
  assessments/{id}                                 Rec   a reviewed activity assessment, with evidence
  notices/{id}                                     Rec   an issued notice: VONA, VAR, VEN, CAP
events/{id}                                        Rec   catalogue event: origin, magnitude, picks, type
observations/{id}                                  Rec   manual and visual observations
forecasts/{id}                                     Rec   a probabilistic forecast run (event tree, model output)
scenarios/{id}                                     Decl  a what-if: dispersal, lahar path, lava flow
```

| Resource | Purpose and key fields |
|---|---|
| **Volcano** (global) | GVP number, name, type, summit point and elevation, country. Public reference data, shared across all projects. |
| **MonitoredVolcano** | The observatory's record for one volcano: responsible observatory, monitoring networks, `alertScheme`, and `status.alertLevel` and `status.aviationColourCode`. Both status fields are **derived** from the latest approved Assessment. Nobody edits them directly. |
| **Event** | A seismic or volcanic event. The type vocabulary covers VT, LP, VLP, hybrid, tremor episode, explosion, rockfall, pyroclastic density current, lahar and lava-dome collapse. Origins, magnitudes and picks follow QuakeML 1.2. `status.evaluation`: automatic, preliminary, reviewed. |
| **Assessment** | A recorded judgement: the observed state of the volcano at a time, the proposed alert level, the evidence (references to streams over time windows, datasets, events, forecasts), the author and the reviewer. A reviewer publishes it; the author can publish their own only with the publish-own permission. Approval is what changes the alert level. |
| **Notice** | An issued communication. `kind`: VONA (ICAO format, aviation colour), VAR (activity report), VEN (eruption notice), CAP 1.2 (public alert). It is generated from an Assessment, approved, then issued to its channels. Once issued it is never changed. A correction is a new notice. |
| **Forecast** | Output of a forecasting method (for example a Bayesian event tree), with its inputs, method version and probabilities. Decision support only. |
| **Scenario** | A declared what-if run: ash dispersal (for example FALL3D), lahar inundation, lava flow. Outputs are Dataset items. |

**The decision chain is the provenance graph.** Every notice can answer, through recorded references:
which assessment, which evidence, which pipeline versions, which stream epochs, which equipment, and which
calibrations. This is the reason the facts in section 5.2 are recorded and bitemporal.

```
Notice ─issuedFrom→ Assessment ─evidence→ Event | Dataset item | Stream window | Forecast
                                              │
                         Pipeline run ─used→ Stream epochs ─derivedFrom→ Installation, Connection, Calibration
                                                                            │
                                                                         Equipment ─model→ EquipmentModel
```

## 6. Interoperability: standards as projections

The model is stored once. Each standard is an export or an API generated from it.

| Standard | Version | What kaldera produces or reads |
|---|---|---|
| FDSN StationXML | 1.2 | Network, station, channel epochs and responses, from derived StreamEpochs |
| FDSN Source Identifiers | 1.0 | Stream external ID, derived from names |
| miniSEED | 3 | Waveform records at rest and in transfer |
| FDSN web services | station 1, dataselect 1, availability 1, event 1 | Read APIs for partners and ObsPy users |
| SeedLink | 4 | Real-time waveform feed to and from partners |
| QuakeML | 1.2 (BED) | Event catalogue export |
| OGC SensorThings API | 1.1 (2.0 was in public review Dec 2025 to Jan 2026; adopt it when final) | Telemetry read API: Thing = Platform, Sensor = EquipmentModel and Equipment, Datastream = Stream |
| ISO 19156:2023 (Observations, measurements and samples) and W3C SOSA/SSN | — | Conceptual basis of Stream, Platform, ObservedProperty and Feature of interest |
| I-ADOPT (RDA) | 1.0 | Decomposing observed properties into property, object of interest and context |
| UCUM | — | Units |
| GeoJSON (RFC 7946), WGS 84 | — | All geometry |
| STAC | 1.x | Raster and product datasets, satellite harvest |
| DCAT and EPOS-DCAT-AP | v3 | Catalogue exchange with EPOS and data portals |
| WOVOdat | — | Export of monitoring data for the global database |
| ICAO VONA (Doc 9766) | — | Aviation notices |
| OASIS CAP | 1.2 | Public alerts |
| CloudEvents | 1.0 | Event envelope |
| OpenLineage, W3C PROV-O | — | Run lineage and the provenance graph |
| OpenTelemetry | — | Platform and agent observability |

Prior art for the physical model: GeoNet's `delta` metadata system in New Zealand already separates network, station, site,
asset, installation and connection, each with time ranges. It is the closest operational design to section 5.2 and is
worth reading before implementing it.

## 7. Where research meets the model

Each item below is labelled **Proven** (in operational use), **Emerging** (used in pilots and early operations) or
**Research** (published but not operational). The model has a place for each one now, so no redesign is needed when it matures.

| Area | Status | Where it fits |
|---|---|---|
| ML phase pickers and detectors (PhaseNet, EQTransformer; SeisBench has more than 80 pretrained weight sets) | Proven | Model + Pipeline; outputs Events with `evaluation: automatic` |
| Distributed acoustic sensing on fibre at volcanoes (Etna, Vulcano, La Palma; RNN-DAS for real-time VT detection, 2025; SeisBench DAS, 2026 preprint) | Emerging | Array resource; das-interrogator Equipment; fibre-cable Platform; bulk priority; Zarr archive |
| Seismic foundation models (SeisLM, SeisCLIP) | Research | Model with `intendedUse: research`; fine-tuned versions registered with lineage |
| L-band InSAR from NISAR (public L-band data from July 2026) together with Sentinel-1 | Emerging (NISAR), Proven (Sentinel-1) | Satellite Platform; STAC harvest; Pipeline for time series; Dataset items |
| Satellite SO₂ (TROPOMI) and thermal hotspot services | Proven | External Dataset items; evidence in Assessments |
| Edge inference to trigger high-resolution capture | Emerging | Deployment to the edge; Command `captureClip`; bulk priority class |
| Volcano digital twins (DT-GEO prototypes 2022–2025, ESA GET-it, USGS Powell Center) | Research | Scenario + Forecast; state estimates as Dataset items fed by streams through lineage |
| Data-limited eruption forecasting, transferable across volcanoes (EGU 2026) | Research | Forecast with method version and evaluation; decision support only |
| Bayesian event trees for eruption forecasting (BET_EF) | Proven in several observatories | Forecast resource |

Two rules apply to every item in the table:

1. Machine output enters the decision plane only as **evidence** referenced by a human Assessment. The model records
   which model version produced it.
2. An automatic product is never overwritten by a reviewed one. The reviewed version is a new record that supersedes it,
   so the automatic baseline can be evaluated later.

## 8. Open questions

1. **Project granularity.** Is it one project per volcano, or one per observatory? Recommendation: one operational
   project per observatory, and a separate project for each research campaign.
2. **Region boundaries.** Proposed: one region per observatory that can host one, and hosted projects
   in the national region for those that cannot.
3. **Alert schemes in use.** Which schemes must be supported on day one: the four national levels, the ICAO aviation
   colour code, and others for partner countries?
4. **Notice distribution.** Which channels a Notice is issued to: the VAAC (the one responsible for the region), national
   systems such as a national volcano information system, CAP feeds, and SMS gateways.
5. **External data rights.** Which partner and satellite sources may be stored, and under which licences.

## Sources

Cloud and platform design
- Kubernetes API conventions: https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md
- Google API Improvement Proposals: AIP-121, 122, 128, 151, 154, 160, 164: https://google.aip.dev/
- Google Cloud resource hierarchy: https://cloud.google.com/resource-manager/docs/cloud-platform-resource-hierarchy
- AWS ARNs: https://docs.aws.amazon.com/IAM/latest/UserGuide/reference-arns.html
- AWS, Static stability using Availability Zones (Amazon Builders' Library): https://aws.amazon.com/builders-library/static-stability-using-availability-zones/
- AWS, Reducing the scope of impact with cell-based architecture: https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/
- AWS IoT SiteWise asset models, hierarchies and composite models: https://docs.aws.amazon.com/iot-sitewise/latest/userguide/industrial-asset-models.html
- AWS IoT SiteWise asset model interfaces (Aug 2025): https://aws.amazon.com/about-aws/whats-new/2025/08/aws-iot-sitewise-introduces-asset-model-interfaces
- OpenStack Placement: https://docs.openstack.org/placement/latest/
- Zanzibar: Google's consistent, global authorization system (USENIX ATC 2019); OpenFGA: https://openfga.dev/
- CloudEvents: https://cloudevents.io/ · OpenLineage: https://openlineage.io/ · W3C PROV-O: https://www.w3.org/TR/prov-o/

Seismology, geodesy and observation standards
- FDSN StationXML 1.2: https://docs.fdsn.org/projects/stationxml/en/v1.2/overview.html
- FDSN Source Identifiers: https://docs.fdsn.org/projects/source-identifiers/en/latest/definition.html
- miniSEED 3: https://docs.fdsn.org/projects/miniseed3/
- OGC SensorThings API: https://www.ogc.org/standard/sensorthings · 2.0 public comment: https://www.ogc.org/requests/ogc-seeks-public-comment-on-proposed-ogc-sensorthings-api-version-2-0/
- W3C/OGC SOSA and SSN: https://www.w3.org/TR/vocab-ssn/
- STAC: https://stacspec.org/
- EPOS-DCAT-AP v3: https://epos-eu.github.io/EPOS-DCAT-AP/v3/ · EPOS Volcano Observations TCS (Bull. Volcanol. 2024): https://link.springer.com/article/10.1007/s00445-024-01780-2
- WOVOdat schema (USGS OFR 2007-1117): https://pubs.usgs.gov/publication/ofr20071117 · Global Volcano Monitoring Infrastructure Database: https://www.frontiersin.org/articles/10.3389/feart.2024.1284889
- GeoNet delta: https://pkg.go.dev/github.com/GeoNet/delta/internal/stationxml
- Smithsonian GVP: https://volcano.si.edu/

Research
- SeisBench: https://arxiv.org/pdf/2111.00786 · SeisBench DAS: https://arxiv.org/pdf/2609.07558
- SeisLM: https://arxiv.org/html/2410.15765v1 · SeisCLIP: https://arxiv.org/pdf/2309.02320
- RNN-DAS, La Palma (2025): https://arxiv.org/pdf/2503.11622
- DAS at Vulcano (Sci. Rep. 2023): https://www.nature.com/articles/s41598-023-31779-2.pdf · ETH DAS thesis: https://www.research-collection.ethz.ch/items/64ea46af-8599-4268-abfe-b1c7fbbdaa62
- NISAR L-band data release: https://www.earthdata.nasa.gov/news/nisar-l-band-data-released-expanding-record-surface-changes
- Volcano digital twins: USGS Powell Center https://www.usgs.gov/centers/john-wesley-powell-center-for-analysis-and-synthesis/science/a-digital-twin-accelerate · EGU26 abstracts https://meetingorganizer.copernicus.org/EGU26/EGU26-9859.html, https://meetingorganizer.copernicus.org/EGU26/EGU26-18997.html
