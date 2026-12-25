# Events

Kafka topics between platform services. Every topic is declared in the Strimzi topic list
(`deploy/strimzi/base/topics.yaml`); auto-creation is disabled, so a producer cannot publish to a topic that is
not declared there first.

Two kinds of payload travel on them:

- **Records**: plain JSON of a `contracts/go/wire` type (or raw miniSEED 3), for the station data path.
- **Domain events**: CloudEvents 1.0 in structured JSON mode (`content-type: application/cloudevents+json`), for
  changes to records people keep: the registry, the event catalogue, alerts and assessments.

## Topics

| Topic | Key | Payload | Producer | Consumers |
|---|---|---|---|---|
| `telemetry.v1` | station_id | `wire.Observation` JSON, one per message | ingest (`POST /v1/batches`) | projector (ClickHouse `observations`) |
| `ingest.dlq.v1` | station_id | dead letter JSON: `reason`, `received_at`, `observation` (`wire.Observation`), `value_text` when the value was not finite | ingest | none; kept 30 days for inspection |
| `waveform.mseed.v1` | FDSN SID | one miniSEED 3 record; headers `gateway`, `received` | ingest (`POST /v1/waveforms:upload`, `POST /v1/streams:append`) | wavearchive, seedlink, qc |
| `waveform.deadletter.v1` | FDSN SID | the refused miniSEED 3 record; headers `reason`, `gateway`, `received` | ingest | none; kept 30 days to investigate and replay |
| `segment.meta.v1` | SID | `wire.Segment` JSON (metadata only; the bytes are in the object store at `key`) | ingest (`POST /v1/segments:upload`) | projector (ClickHouse `segment_index`) |
| `resource.events.registry` | none (one partition) | CloudEvent, see below | registry | registry in other regions, through the MirrorMaker 2 copy `<region>.resource.events.registry`; the registry also reads its own topic at start to find where publishing stopped |
| `event.catalog.v1` | event id | CloudEvent, see below | events | none in this repository yet; the input for alerting, bulletins and federation |
| `alert.activity.v1` | none (one partition) | CloudEvent, see below | events | alarms (when `KAFKA_BROKERS` is set), which applies each transition to its alarm board |
| `assessment.v1` | none (one partition) | CloudEvent, see below | events | none in this repository yet; kept ten years |
| `alerts.v1` | | reserved | none yet | none yet |
| `asset.events.v1` | | reserved | none yet | none yet |
| `fleet.rollout.v1` | | reserved for fleet rollouts | none yet | none yet |

## CloudEvent types

Type names are `id.kaldera.<domain>.<what>`.

| Topic | `type` | `subject` | `data` |
|---|---|---|---|
| `resource.events.registry` | `id.kaldera.registry.<object_type>.<kind>`, where kind is an object event kind such as created, updated, transition, visit, maintenance, retired | `<object_type>/<object_id>` | `{event: wire.ObjectEvent, object: <the object after the change, or null>}` |
| `event.catalog.v1` | `id.kaldera.event.<action>`: create, update, delete, restore, measure, locate, classify, prefer, invert | event id | the event after the change; only the main catalogue's events are published |
| `alert.activity.v1` | `id.kaldera.alert.<transition>`: firing, updated, acknowledged, resolved | alert id | the alert after the transition |
| `assessment.v1` | `id.kaldera.assessment.<transition>`: create, update, refresh, submit, return, publish, withdraw | assessment id | the assessment after the transition |

Extension attributes: `kalderaregion` (the region that wrote it) and `kalderasequence` (its position in that
region's log, strictly increasing per topic). Catalogue, alert and assessment events also carry `kalderaactor`.

## Rules

- Events are immutable. Corrections are new events that reference the original.
- Station data is keyed by station or stream, so each station's or stream's records stay in order.
- Schema changes are additive within a topic version; a breaking change is a new topic (`.v2`).
