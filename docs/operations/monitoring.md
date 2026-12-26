# Monitoring, logs and health

The platform watches itself with its own health service. It does not run Prometheus. Every service answers the
same probe endpoints, and the health service reads them along with watermarks, Kafka and the stores, and turns
what it finds into incidents. Open incidents reach the on-call team through the alarm board.
None of this can report that the platform as a whole is down; the [outside watchdog](watchdog.md) does.

The console shows the results: Stream health (incidents and history), Event streams (Kafka), Storage (stores and
growth) and the Situation board. All read the health service at `/api/health/`. Reading needs `health.platform.read`.

## The health service

`platform/cmd/health` runs two replicas in `kaldera-platform`. Every `POLL_INTERVAL` (default 15 s) it takes one
snapshot of the platform's signals and applies the rules in `platform/internal/health`. The API is in
`contracts/openapi/health.yaml`.

**Faults by layer.** Each incident has one root cause in one layer, bottom up: field infrastructure, connectivity,
acquisition, streams, data services, applications. A resource that fails only because something below it failed is
listed as impacted, not as its own incident. For each stream the service compares the watermark at the gateway,
ingest and the archive. The first stale hop locates the fault: the archiver, ingest, the gateway's uplink, Scream!,
the gateway, or the station and the post or link it routes through. An application is at fault when its output is
stale and its input is fresh. QC flags (flatline, clipping, GPS unlocked and others) are attached to streams whose
data still arrives.

**Incidents.** Each replica tracks opening and resolution times. Resolved incidents form a history of the last 500,
held in memory, so a restart clears it. On open and resolve, the leader posts a JSON notification to the webhook of
the team that owns the layer. Owners, staleness and lag limits are a settings document of kind `health.rules`; see
[Settings in the database](../architecture/settings.md). Each gateway's canary stream is part of the gateway in the
registry, which health reads with the network.

**Event streams.** With `KAFKA_BROKERS` set, the service samples Kafka every `STREAMS_INTERVAL` (default 15 s):
write rates per topic, and lag per consumer group in messages and in seconds at the topic's write rate. A group
behind its limit, or behind half the topic's retention, is an incident in the streams layer. So are messages that
retention deleted before the group read them. Kafka being down is reported, not treated as the service being
unready. It uses only metadata, offset and config requests, so it never consumes a message, and keeps 30 minutes of
samples in memory for rates and sparklines (`GET /v1/streams`). The Event streams app marks a consumer late beyond
60 s behind, stalled when it is connected and messages wait but it committed nothing for a minute, and stopped when
no member is connected. Partitions a group never committed are counted apart from lag. Sizes are in messages, not
bytes, and SeedLink has no lag because it reads partitions without a consumer group.

**Storage.** Every `STORAGE_INTERVAL` (default 5 m) it measures size, growth and capacity per store: ClickHouse
tables, PostgreSQL databases (through a `pg_monitor` role), the waveform archive and registry files. Each store is
optional. Growth comes from how much each store holds per day of data (archive days, daily ClickHouse partitions,
the segment index by start day, registry files by upload day), averaged over up to the last seven full days, so a
restart loses nothing; a backfill of old data shows on the old days, and monthly ClickHouse partitions are spread
evenly over their days as a labelled estimate. Days until full is free space over growth where the disk is known
(ClickHouse `system.disks`, an SDS archive's filesystem); PostgreSQL shows sizes only. The archive measures itself
(`GET /v1/usage` on wavearchive, cached 10 minutes). The health service reads with least privilege: a read-only
ClickHouse `health` user limited to the system tables and `segment_index`, a PostgreSQL `health` role in
`pg_monitor` that can read no table, and a `health` KafkaUser with describe rights only.

**Version skew.** It reads `/version` from every service in `HEALTH_VERSION_SERVICES`. Services on different
platform releases for longer than `HEALTH_SKEW_GRACE` (default 15 m) raise one incident. The release most services
run is the reference. A rolling upgrade inside the grace period raises nothing.

**Backups.** When a site turns the backup component on, a backup job that failed or is overdue is an incident; see
[Backups](backups.md#the-second-store).

**Audit trail.** Entries changed directly in IAM's database are an incident (`HEALTH_IAM_URL`); see
[Seals](../architecture/auth.md#seals).

The console's versions page lists every service health reads, and every tenant service the app registry declares
(its `service.yaml`). The local demo writes the address of each service it starts to a file named by
`HEALTH_VERSION_SERVICES_FILE`, which health re-reads.

Workers with no Kubernetes Service (rsam, spectral, magnitude, classifier, detector, mlpicker) cannot be read, so
they report instead. With `KALDERA_HEALTH_URL` set, the Python SDK's `serve_health` starts a heartbeat: every 30 s
it posts the same release, commit and build-inputs hash as `/version`, with the pod name and start time, to
`POST /v1/health/heartbeats` (permission `health.heartbeats.report`; the service is the token's `service:<name>`).
Health keeps the latest heartbeat of each instance in its database, so every replica sees it, and lists the newest
instance heard within 2 minutes. A worker that has gone silent for longer is listed as not answering, with the
build it last reported. A heartbeat that fails is only logged; the worker carries on and tries again 30 s later. A
declared service that health has no address for and has never heard from is listed as unknown rather than left out.

Live camera feeds that are meant to be always on but show no picture are also incidents, when `HEALTH_LIVE_URL` is
set.

## Probes and status endpoints

Every Go service uses `platform/internal/server`. Python workers use `serve_health` in the Python SDK, and the
Python API services serve the same paths themselves. All of them serve:

- `GET /healthz`: liveness. Always 200 while the process runs. It never checks dependencies, so a database outage
  does not restart every replica at once.
- `GET /readyz`: readiness. 200 only when every check passes (for example the database and OpenFGA) and the
  service is not shutting down. On SIGTERM it turns 503 first, so traffic drains.
- `GET /version`: the platform release (`KALDERA_RELEASE`), the commit and the build-inputs hash.

`/readyz` and `/version` carry the `Kaldera-Release` and `Kaldera-Commit` headers. Kubernetes uses `/healthz` for
liveness and startup probes and `/readyz` for readiness. The health service probes `/readyz` of the core data path
(`HEALTH_SERVICES`: ingest, wavearchive, fdsnws, seedlink, qc, registry, device).

Some services add their own status: wavearchive serves `/v1/watermarks` and `/v1/usage`, federate serves
`/v1/stats`, and QC's stream report carries its counters. Some background workers make `/readyz` depend on recent
work; RSAM, for example, is ready only when a computation succeeded within the last 3 minutes plus its lag.

The platform's services expose no Prometheus `/metrics` endpoint. CloudNativePG has its pod monitor turned on, but
the repository installs no Prometheus to scrape it. `metrics-server` provides resource metrics for autoscaling only.

## Leader election

Services with more than one replica elect a leader with a Kubernetes Lease (`platform/internal/lease`, and
`kaldera.lease` in Python). Every replica does the same work; only the leader performs side effects that must
happen once. The Lease name is `LEADER_LEASE`, for example `health`, `qc`, `rsam`, `detector` or `similarity`.

There is no common status endpoint for it. Look at the Lease objects with
`kubectl -n kaldera-platform get lease`, or for the `leader election` log line each replica writes when it gains
or loses the lead. QC's stream report and the similarity worker's status include a `leader` field.

## Health on the alarm board

The alarms service polls `GET /v1/health` every `ALARMS_POLL_EVERY` (default 30 s; `ALARMS_HEALTH_URL` points it at
the health service). Each open incident becomes one alarm, keyed `health:<incident key>`, with the root cause as
its subject. It clears when the incident resolves.

Severity follows the root cause: a service, gateway, acquisition server or anything in the data-services layer is
high; a single stream is low; everything else, a failed
backup included, is medium. The seeded routing rule "Platform health" sends health
alarms of medium and above to the platform team with notification on. Change it in the Alarms app; see
[Alarms](../duty/alarms.md).

## Logs

Alloy runs on every node and sends every pod's output to Loki, both in namespace `kaldera-logs`, labelled
`service`, `namespace` and `level`. Loki keeps 30 days in the object store, in bucket `kaldera-logs`, which is owned by
the `loki` object user. Create the bucket the same way as the others. Only the `logs` service queries Loki; the
console's Logs app reads them through it at `/api/logs/`, which needs `logs.lines.read` (the `log_reader`
relation, granted on purpose). The logs service answers volume over time, the services and stations that have
lines, and the lines themselves (`contracts/openapi/logs.yaml`). Stations push their own lines; see
[the station agent](../edge/agent.md).
