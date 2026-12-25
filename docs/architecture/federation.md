# Regions, observatories and federation

One deployment serves one observatory and the volcanoes it monitors. Many observatories run many regions, which federate.

## Regions, zones and cells

| Cloud term | kaldera term | Meaning | Example |
|---|---|---|---|
| Region | **Region** (a cell) | One observatory's complete platform deployment: its own cluster, databases, archive and ingest. It can be air-gapped. | `id-obs1` (the Volcano 1 observatory in Main City) |
| Availability zone | **Zone** | A failure domain inside a region: separate rack, power feed and switch. | `id-obs1-a` |
| Edge location, Outposts | **Edge site** | A station or repeater running the edge agent with local storage and policy. | Platform `stn01` |
| Global services | **Global plane** | Identity federation, reference catalogs, cross-region discovery. Optional. | `global` |

A region usually serves one observatory and all the volcanoes it monitors. A national agency with many
observatories runs many regions under one organization, and the regions federate. The front door (planned, not
built) belongs to its region. It sits outside the office building, in the region's second failure domain.

## What crosses between regions

The national region (`deploy/k8s/overlays/national`) pulls from each observatory region over open protocols, so a
partner running SeisComP or Earthworm can take part too. Every resource has one home region, the only one that
accepts writes for it; other regions hold read-only copies, so there are no write conflicts to merge.

| What | How |
|---|---|
| Realtime waveforms | `federate` (one instance per region) reads the region's SeedLink 4 over TLS (listener 18500) for `NET_STA` patterns and stream selectors (`FEDERATE_STATIONS`, `FEDERATE_SELECT`) and posts the records to national ingest as producer `federation-<region>`. The last sequence per station is saved only after ingest accepts the batch, so a restart resumes without gaps, and a record delivered twice is stored once. Without a TLS CA it refuses to start in production. |
| Registry changes | The change log is the outbox: one registry replica (PostgreSQL advisory lock) copies every entry to `resource.events.registry` as a CloudEvent (type `id.kaldera.registry.<object>.<kind>`, extensions `kalderaregion` and `kalderasequence`) carrying the object as it is after the change, so a copy needs no call back across the WAN. It resumes after the topic's newest event and refuses a topic whose history is not its own. Kafka MirrorMaker 2 (`deploy/strimzi/overlays/national`) carries the topics as `<region>.resource.events.registry`. The national registry keeps a read-only copy per region, applying an event only when its sequence is newer, so replays and duplicates do not matter. `GET /v1/regions` shows each region's progress, so a WAN outage shows as staleness; `GET /v1/regions/{region}/objects` serves the copies. |
| Station inventory | `federate inventory` reads each region's `GET /v1/inventory` every 10 minutes into the national registry, one document per region. National ingest and fdsnws use the merged inventory, which records each station's home region. An unreachable region keeps its last copy. A station this region owns is never replaced, and a code two regions claim keeps its first owner. Partners without kaldera are harvested from any FDSN station service (`"format": "stationxml"` in the remotes file) through the StationXML importer, also `inventory import-stationxml`. |
| Data not held nationally | National dataselect forwards a stream it holds nothing for to the stream's home region (miniSEED 3, records exactly as stored). A region that cannot be reached is left out and named in the `X-Kaldera-Unreachable-Region` header, so a partial answer is never taken for a complete one. |
| Archive copy | The `archive-replicate` CronJob (`wavearchive replicate`) copies each region's archive through dataselect every hour, hour by hour up to two hours before now (so gateway backfill has landed). Records keep their exact bytes and are stored once, so a window copied twice changes nothing. A cursor per stream, kept in the archive's bucket, means each run fetches only new hours. |
| Gateway status | Gateways push status to their region's device service; health and the console read it there, so nothing reaches into an observatory's LAN. |

When a link fails both sides keep working; on reconnect SeedLink resumes from its sequence and MirrorMaker from its
committed offsets.

## Edge and cell autonomy

What each part does when it is cut off:

| Cut off from | Keeps doing | Stops doing |
|---|---|---|
| Station loses its uplink | Samples, buffers (days to weeks), applies its degradation policy, runs local detectors, captures event clips | Delivery. Backfill resumes in order when the link returns. |
| Region loses the global plane | Everything: ingest, storage, analysis, assessments, notices, local logins (cached identity) | Cross-region search and federation |
| Region loses the office building | The front door, once built, keeps accepting data; until then stations buffer. Notices can be issued from the front door's minimal decision service, if deployed. | Analysis on the office cluster |

Rules that make this work:

- Desired state reaches the edge as versioned, signed documents. The agent applies the last valid one and never
  waits for the cloud to act.
- Tokens are verified locally with IAM's Ed25519 public keys. Services refresh IAM's keys and revocation list
  every 30 seconds and keep the last copy while IAM is unreachable.
- Every cross-service read in the data plane uses a cache with a stated staleness limit.
