# Storage growth, scaling and availability

## Storage growth

What grows, where, and how to make room. The rule that ties it together: each store behind Kafka is the record,
and Kafka must keep data longer than the longest outage of the consumer that copies it there.

### Waveform archive (object store, index in ClickHouse)

- **What grows.** Objects in the archive bucket (`kaldera-waveforms`), one per stream and day after the nightly
  compaction, and one `waveform_index` row per record. Nothing is ever deleted: the archive is permanent.
- **How it is written.** `ARCHIVE_BACKEND` picks SDS files (development, single node) or S3 with the ClickHouse
  index (the cluster); the archiver, dataselect, export and series all read through the same interface. Objects are
  immutable: each flush (every 30 s or 20,000 records on S3) writes one object per stream, keyed by the SDS path, the
  first record's start and a hash of the content (`waveforms/2026/XX/STN01/HHZ.D/XX.STN01.00.HHZ.D.2026.331/20261127T050000.000000000Z-<hash>.mseed3`),
  so a replayed batch writes the same key and bytes. A write first asks the index which records exist (same identity:
  a duplicate, skipped; same start and sample count with another CRC: a conflict, kept and counted), then writes the
  objects, inserts the index rows (a ReplacingMergeTree on the identity, read with `FINAL`), and only then commits
  the Kafka offsets. Reads fetch each contiguous run of an object with one ranged GET. The archive therefore trails
  realtime by up to one flush; SeedLink does not. Nightly compaction (`wavearchive compact`) rewrites each closed day
  as one content-keyed object, points the index at it, and deletes only objects no index row still references, so a
  flush that crossed midnight stays until both its days are compacted. With `KALDERA_ENV=production` TLS to the
  object store is required.
- **Expanding.** The bucket grows with the object store. Add capacity there (Ceph OSDs, or a larger cloud quota);
  nothing in the platform changes.
- **Writers.** `wavearchive` is a Deployment with two replicas and a PodDisruptionBudget. The replicas share the
  `wavearchive` consumer group, so each stores the partitions of `waveform.mseed.v1` it is assigned. A pod keeps
  only the batch it has not committed, and Kafka replays that after a crash. Records are keyed by stream, so a
  stream has one writer, except for a moment during a rebalance or a rolling update. If two writers store the same
  record then, the index keeps one row for it, and compaction later deletes the objects nothing points into. Add
  replicas for throughput, up to the topic's 24 partitions. `GET /v1/watermarks` reads the shared index, so every
  replica reports every stream stored in the last day.
- **Readers.** `fdsnws` reads the bucket and the index and scales on its own.
- **Moving from the StatefulSet.** ArgoCD does not prune. After the first sync with the Deployment, delete the old
  StatefulSet once the Deployment is Ready ([Bootstrap checklist](deployment.md#bootstrap-checklist)). Running both for a while
  is safe.
- **Schema.** The index's migrations run with every other ClickHouse migration in the `projector-migrate` PreSync
  Job. The replicas run with `CLICKHOUSE_MIGRATE=check` and wait until the Job has applied them; unset (the local
  stack) they apply them at start.
- **Orphans.** An object a writer stored but never indexed (a crash, two writers at once) is deleted by
  `wavearchive-compact` once it is more than an hour old.

### ClickHouse

| Table | Grows by | Default lifetime | Default cold after |
|---|---|---|---|
| `waveform_index` | one row per waveform record | kept | 180 days |
| `observations` | one row per telemetry reading | kept | 90 days |
| `segment_index` | one row per segment file | kept | 365 days |
| `qc_minute` | one row per stream and minute | 400 days | 30 days |
| `qc_soh` | one row per status block | 400 days | 30 days |
| `qc_psd` | one row per seismic channel and half hour | 400 days | 30 days |

- **Tiering.** The `default` storage policy (`deploy/data/clickhouse/clickhouse.yaml`) has a `hot` volume, the local
  disk, and a `cold` volume, an S3 bucket behind a 20 GiB local cache. Parts move to `cold` when their table's TTL
  says so, or when the hot disk is 90% full. The bucket URL and keys are in OpenBao at `clickhouse/cold-s3`
  (`endpoint` is the full URL with bucket and prefix, plus `access-key` and `secret-key`), and reach the pod through
  the `clickhouse-cold-s3` ExternalSecret. Create the bucket first. On a server without a `cold` volume, such as the
  local stack, everything stays on local disk.
- **Retention is a setting.** The defaults in the table are the platform's decision for every site: records are kept
  and derived data is kept 400 days. The migrations give only the QC tables (`qc_minute`, `qc_soh`, `qc_psd`) a
  TTL, the 400-day delete, so they are bounded before the retention job first runs. The `clickhouse-retention` CronJob
  (`projector retention`, every night) sets every table's TTL, cold move and delete, from the defaults in
  `platform/internal/clickhouse/retention.go` and from the `clickhouse-retention` ConfigMap, which a site patches in
  its overlay:
  `RETENTION_COLD_DAYS: "observations=30"` and `RETENTION_DELETE_DAYS: "qc_minute=730"`. Use `table=days` lists, and
  0 for never. A TTL is altered only when its policy changes, because ClickHouse then recalculates it over every
  existing part (a background mutation). To apply a change at once, run
  `kubectl create job --from=cronjob/clickhouse-retention retention-now`.
- **Expanding the hot disk.** Raise the size in the `data` volume claim template. The operator grows the PVC while
  ClickHouse runs, if the storage class allows expansion. Shrinking is not possible.
- **Adding replicas later.** Deploy ClickHouse Keeper (three nodes, with the Altinity operator's
  `ClickHouseKeeperInstallation`) and point the installation at it. Then add a migration that creates each table
  again as `Replicated*MergeTree` under a new name, copies the data (`INSERT INTO new SELECT * FROM old`, one partition
  at a time), switches the code to the new name in the next release, and drops the old table in the release after
  that. This follows the expand and contract rules for migrations: `RENAME` and `DROP` are refused unless allowed.
  Finally, set `replicasCount: 2`.
- **Adding shards later.** Only after replicas, and only when one node cannot hold the hot data. Shards need a
  `Distributed` table in front of each sharded table and a sharding key (`sid` for the waveform index and QC,
  `station_id` for observations). Raise `shardsCount`. Existing data stays on the first shard unless it is copied.

### Kafka

- **What grows.** Broker volumes, by topic retention multiplied by replication (3). Nothing sets
  `retention.bytes`, so a full disk is never fixed by dropping data that is not archived yet.
- **Retention and the archive.** `waveform.mseed.v1` and `telemetry.v1` keep 7 days. Records reach the bucket and
  ClickHouse within one flush (30 s for the archive), and only committed offsets count. A wavearchive or projector
  outage longer than 7 days loses data, so the health service alerts well before that (below). `segment.meta.v1` keeps 30 days, so the segment index can be rebuilt by replaying it.
- **Lag alerts.** The health service turns a consumer group that falls behind into an incident in the streams layer
  (kind `consumer-group`), posted to that layer's owner like any other incident. A group may be behind by at most
  its limit, measured as time at the topic's write rate, and never by more than half the topic's retention. Messages
  deleted by retention before the group read them always open an incident, and the Event streams page shows the
  count. Limits are set in the health configuration:
  `"kafka_lag": {"after": "15m", "groups": {"wavearchive": "10m", "scratch-tool": "off"}}` (default 15 minutes; `off` ignores
  a group). A limit that is not a duration stops the service at start.
- **Disk.** Raise `size` in the `brokers` KafkaNodePool. Strimzi grows the PVCs online when the storage class allows
  expansion. Shrinking is refused. You can also add a JBOD volume (a new `id`), and Strimzi adds it to the brokers.
- **Brokers.** Cruise Control is enabled in the Kafka resource. Raise `replicas` in the `brokers` pool, then move
  partitions onto the new brokers with a `KafkaRebalance` in `add-brokers` mode, check the proposal, and approve it
  (`deploy/strimzi/examples/kafka-rebalance.yaml`). Before removing brokers, empty them with `remove-brokers` first.
  Strimzi can also run these rebalances on its own (`cruiseControl.autoRebalance`); that is not enabled yet.
- **Partitions.** You can add partitions, but this moves keys between partitions, and so changes the order of a
  stream's records for a moment. It also changes which archiver and seedlink partition a stream belongs to. Add
  them in a quiet hour, and only to raise the consumer ceiling.

### PostgreSQL (CloudNativePG)

- **What grows.** The control-plane databases (registry, events, IAM audit, fleet, device heartbeats), WAL, and the
  backups in the backup bucket.
- **Shape.** Three instances on three nodes, with one synchronous standby. The operator keeps PodDisruptionBudgets:
  one replica may be evicted at a time, and the primary never. Before you drain the primary's node, run
  `kubectl cnpg promote kaldera-pg <other instance>`, or the drain waits. Updates restart the replicas first and
  then switch over (`primaryUpdateMethod: switchover`).
- **Disk.** Raise `storage.size` or `walStorage.size`. With `resizeInUseVolumes`, the operator grows the running
  PVCs if the storage class allows expansion.
- **Backups.** A base backup runs every night and WAL is archived continuously to the backup bucket. Both are kept 30
  days (`retentionPolicy`). The window you can restore to is the last 30 days.
- **Device and registry.** device keeps desired state, heartbeats and gateway reports in `device_desired`,
  `device_heartbeats` and `device_gateways`; a desired-state write bumps the version in the same statement, and late
  heartbeats or reports never overwrite newer ones. The registry keeps its whole network document as one JSONB row
  (`registry_document`): a write takes the row lock, applies the change, validates the whole document and appends
  the chained change-log entry, and each replica checks the version before serving from its cache. Attachment
  content is in the object store (bucket `kaldera-registry`, key `blobs/<sha256>`), written before the record that
  points at it. Without a database URL both fall back to files for one replica; `KALDERA_ENV=production` refuses
  that (and, for the registry, anything but `REGISTRY_BLOBS=s3`).
- **Reporting.** The operator also creates `kaldera-pg-ro` (replicas only) and `kaldera-pg-r` (any instance).
  Point reporting and heavy read-only queries at `-ro`, with a read-only role, so they never load the primary.

### Loki

Logs are kept 30 days (`limits_config.retention_period` in `deploy/gitops/apps/loki.yaml`). The compactor deletes
chunks and index from the `kaldera-logs` bucket two hours after marking them. Only one replica runs it at a time.
The local volumes hold only the WAL and the compactor's working files, so the bucket is what grows. To keep logs
longer, raise `retention_period`. For a shorter period on noisy streams, use `retention_stream`.

### Rough sizing

Per station and year, before replication in the object store or Ceph. Assumptions:

- Three components (a broadband seismometer).
- Steim-2 compression at about 1.5 bytes per sample (quiet sites compress better, noisy ones worse).
- One miniSEED record per second of data.
- 20 telemetry channels read once a minute.
- One state-of-health block a minute.

Measure your own data and replace these figures. The index and QC sizes come from `system.parts` in ClickHouse, and
the archive size from `GET /api/wavearchive/v1/usage`.

| Data | Where | 20 Hz | 50 Hz | 100 Hz | 200 Hz | Kept |
|---|---|---|---|---|---|---|
| Raw waveform (3 channels) | object store | 3 GB | 7 GB | 14 GB | 28 GB | always |
| Waveform index | ClickHouse | 2 GB | 2 GB | 2 GB | 2 GB | always (cold after 180 days) |
| Waveform in Kafka (7 days × 3 replicas) | brokers | 0.4 GB | 0.8 GB | 1.5 GB | 3 GB | 7 days |
| QC minutes | ClickHouse | 0.1 GB | 0.1 GB | 0.1 GB | 0.1 GB | 400 days |
| Telemetry observations | ClickHouse | 0.1 GB | 0.1 GB | 0.1 GB | 0.1 GB | always (cold after 90 days) |
| State of health | ClickHouse | 0.01 GB | 0.01 GB | 0.01 GB | 0.01 GB | 400 days |

Some figures do not depend on the sample rate:

- The index scales with records, not samples. Longer records shrink it in proportion.
- Segment data is extra: a GNSS receiver at 30 s adds about 0.4 GB a year of RINEX, and a camera taking one 300 kB
  image every ten minutes adds about 16 GB.
- Logs are counted for the whole cluster, not per station. At INFO level they are a few GB in the bucket over the
  30 days kept.
- PostgreSQL grows by well under 1 GB a year for a network of tens of stations.

## Scaling and availability

Every platform workload runs at least two replicas, rolls out one pod at a time (`maxUnavailable: 0`), has a
PodDisruptionBudget of `minAvailable: 1`, and prefers to put its replicas on different nodes (a hostname spread
added to every Deployment in `deploy/k8s/base/kustomization.yaml`) and different zones where nodes carry
`topology.kubernetes.io/zone` (OpenStack availability zones). A node drain or a release therefore never takes a
service to zero.

**Graceful shutdown.** Go services stay up for `SHUTDOWN_DRAIN_DELAY` (10 s) after SIGTERM while reporting unready,
then drain for up to `SHUTDOWN_TIMEOUT` (25 s), inside a 40 s `terminationGracePeriodSeconds`. The console's nginx and
OpenFGA, which stop at once on SIGTERM, wait 10 s in a `preStop` sleep. The elected applications receive no Service
traffic; on SIGTERM they release their Lease, and the standby takes over within two seconds.

### What scales, and on what

| Kind | Workloads | Signal | Limits |
|---|---|---|---|
| Stateless APIs | console, dataapi, fdsnws, events, ingest, iam, openfga, registry, device, fleet, logs, access, planner, broadcast, deformation, twin, aviation, obslog, lahar, gas, alarms, live | CPU of the service's container at 70% (HPA, `autoscaling/v2`); memory at 80% too for dataapi and fdsnws | 2 at least; 3 to 8 at most (`deploy/k8s/base/autoscaling/hpa.yaml`) |
| Kafka consumer groups | projector (groups `projector`, `projector-segments`) | consumer lag (KEDA ScaledObject): 5000 telemetry rows or 500 segment records per replica | 2 to 6, below the 24 partitions of `telemetry.v1` |
| Kafka consumer groups | wavearchive (group `wavearchive`) | consumer lag (KEDA ScaledObject): 20000 records per replica | 2 to 8, below the 24 partitions of `waveform.mseed.v1` |
| Elected (active and standby) | detector, mlpicker, magnitude, locator, classifier, rsam, spectral, qc, health | none: one replica works and one stands by | 2 replicas, fixed |
| Fixed | seedlink (2) | none | raised by crisis mode |

Scaling up reacts within a minute and doubles at most every 30 s. Scaling down waits five minutes, then removes one
pod a minute. metrics-server (CPU and memory) and KEDA (lag) are ArgoCD applications in wave -2, mirrored like the
other charts. KEDA reads lag with its own Kafka user, `keda`, which may only describe the three groups and their
topics ([Kafka](#kafka)): both ScaledObjects use the TriggerAuthentication `kafka-keda`, with the CA from
`kafka-cluster-ca` and the certificate and key from `kafka-user-keda`.

The platform application ignores replica counts written by `kube-controller-manager` (`ignoreDifferences` with
`managedFieldsManagers`, and `RespectIgnoreDifferences`), so ArgoCD neither reports nor resets what the HPAs and KEDA
set. The `replicas:` in Git is the starting count, and it stays authoritative for Deployments without an autoscaler.

The ClickHouse migrations run once, from the `projector-migrate` PreSync Job. projector, qc and wavearchive run with
`CLICKHOUSE_MIGRATE=check`, so their replicas never migrate at the same time. ClickHouse has no locks.

### Elected workloads: why they do not scale out

These applications do work that has to happen once: post a detected event, write a magnitude, an origin or a
classification, publish an RSAM minute, store a QC minute, send an incident webhook. Two replicas would do it
twice. Some of them also need every station at once, such as network coincidence and phase association. Each pair
therefore elects a leader with a Kubernetes Lease named after the workload. The election lives in
`platform/internal/lease` for Go and `kaldera.lease` for Python, with the service accounts and roles in
`deploy/k8s/base/leader-election`. The leader renews the Lease every 5 s. A standby takes over 15 s after the last renewal it saw (a crash), or within 2 s
of a release (a rolling update). A leader that cannot reach the API server for 10 s stops acting before anyone else
may start. The standby stays warm, so a takeover is fast:

- detector: both replicas read SeedLink and run STA/LTA, so the standby's filters and LTA are already settled. Only the
  leader posts.
- mlpicker: both buffer every station's components. Only the leader runs PhaseNet, so the standby costs little CPU.
  Events still being associated at the moment of a takeover are lost, and the detector covers them.
- magnitude, locator, classifier: both follow the catalogue's change stream and so stay ready. A new leader first
  catches up on the window it may have missed: the configured backfill when it first leads, then the last hour.
- rsam, spectral: a new leader resumes from its saved minute, or recomputes the last hour. The archive stores the
  identical records once.
- qc: each replica reads every partition of `waveform.mseed.v1` without a consumer group, starting a few minutes
  back, so both hold the minutes and flags of every stream and either answers `/v1/qc/streams`. Only the leader
  stores. The standby holds back its last minutes and stores them when it takes over, and `qc_minute` keeps one row
  per stream and minute. QC therefore scales up, with more CPU per pod, and not out.
- health: both evaluate the same signals and serve the same report. Only the leader posts to the owners' webhooks.

**Sizing qc.** Both replicas do the full work, so size them alike, and size the node so it can hold one. CPU grows
with the samples per second across the network (every record is decoded), memory with the number of streams (each
keeps its open minutes, its baseline and its flags). Measure in the pilot: watch the `qc` container's CPU and working
set in a busy hour, set the CPU request to that peak plus half, and the memory limit to twice the working set. Raise
both in the overlay as stations are added, and check that the latest minutes in `/v1/qc/streams` stay within a few
minutes of real time (the grace is 2 minutes by default; it is part of QC's tuning, a settings document). A pod that no longer fits on one node is the limit of
this design.

The Leases are created by the pods, not kept in Git: ArgoCD would undo every renewal. `kubectl get lease -n
kaldera-platform` shows who leads.

Each workload's service account may get and update only its own Lease, but `create` cannot be limited by name in
RBAC, so it may create any Lease in the namespace. That is acceptable: the permission is a Role in
`kaldera-platform`, not cluster-wide; a Lease holds no data; and an existing Lease, which every elected workload
has from its first start, cannot be changed or deleted by another workload's account. The one abuse left, a pod
creating another workload's Lease before that workload ever ran, needs a pod already compromised inside the namespace,
and shows at once in `kubectl get lease` as a holder that is not one of that workload's pods. Deleting the Lease
clears it.

Two workloads remain true singletons. **live-relay** (MediaMTX) binds each WebRTC session to the pod that answered
it and publishes media on one LoadBalancer address. A second pod would break sessions, so it is recreated on update
and a release drops open viewers for a few seconds. The **notebooks hub** (JupyterHub) keeps its state on a
ReadWriteOnce volume, and JupyterHub runs one hub only. Neither is on the alerting path. Neither has a
PodDisruptionBudget, because a budget on one replica would block every node drain.

### Crisis mode

Ahead of an expected surge, such as a raised alert level or a felt earthquake, uncomment the one line in the overlay
the platform application syncs (`deploy/k8s/overlays/office/kustomization.yaml`, or the national overlay):

```yaml
components:
  - ../../../releases/v1.4.0
  - ../../components/crisis
```

Commit it and push it to the internal Git server. The component (`deploy/k8s/components/crisis`) raises the
autoscalers' minima:

- 4 replicas each: console, ingest, events, fdsnws, dataapi;
- 3 replicas each: iam, openfga, broadcast;
- 3 replicas: the projector's lag-driven floor;
- 3 replicas: SeedLink.

The autoscalers still scale above these minima. ArgoCD picks the commit up at its next repository poll, every
three minutes by default (`timeout.reconciliation`), or at once with **Refresh** and **Sync** on the platform
application or `argocd app sync platform`. The new pods are ready within a minute or two after that. To end crisis
mode, comment the line out again and push; the HPAs then scale down one pod a minute after five quiet minutes.

### Open points

- The maxima suit three office nodes. An overlay raises `maxReplicas` on a larger cluster, and on OpenStack the
  cluster autoscaler adds nodes when pods stay pending.
