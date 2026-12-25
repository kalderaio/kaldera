# Backups

What is backed up, how to turn on a second copy, and how to restore. Sizes and growth are in
[Storage growth and scaling](storage-and-scaling.md).

| Data | In the cluster | In the second store (when turned on) | Most you can lose with the first store |
|---|---|---|---|
| PostgreSQL | nightly base backup and continuous WAL, 30 days | copied hourly | about an hour |
| Waveform archive | 3 replicas | copied daily, each day once compaction has joined it | about 4 days |
| Registry attachments, segment files, thermal rasters, agent builds | 3 replicas | copied daily | a day |
| ClickHouse | nothing | full backup weekly, changes daily, 30 days | a day |
| OpenBao | 3 replicas | snapshot daily, 30 days | a day |

Kafka holds the last 7 days of waveforms. If it survives, those days can be stored again ([ClickHouse](#clickhouse-1),
step 4). Without the second store, losing the Ceph cluster loses the archive, ClickHouse's cold data and the PostgreSQL backups together.

## The second store

The `backup` component (`deploy/k8s/components/backup`) runs the `backup` command as CronJobs. It is off until a site
turns it on, because only the site can choose the destination: any S3 store outside this Ceph cluster, best in another
building.

1. Create a bucket there, with versioning or object lock if the store offers it. The backups contain personal data and
   password hashes; turn on encryption at rest.
2. Store `endpoint` (host:port), `bucket`, `region`, `access-key` and `secret-key` in OpenBao at `backup/s3`.
3. Let the job take OpenBao snapshots:

   ```sh
   printf 'path "sys/storage/raft/snapshot" { capabilities = ["read"] }' | bao policy write backup -
   bao write auth/kubernetes/role/backup bound_service_account_names=backup-openbao \
     bound_service_account_namespaces=kaldera-platform policies=backup ttl=10m
   ```

   The job connects to `openbao-active.openbao.svc`, which OpenBao's certificate must name.
4. Uncomment `../../components/backup` in the site's overlay, above the release, and narrow the last rule of its network
   policy to the store's addresses. ClickHouse writes to the store itself, so its pod must reach it too.
5. Start each job once and read its log: `kubectl -n kaldera-platform create job --from=cronjob/backup-waveforms first`.

The first waveform copy moves the whole archive. It may take more than one run; each continues where the last stopped.

**What a copy does.** It copies new objects. An object deleted from the source stays in the copy for 30 days (7 for the
PostgreSQL bucket, which already keeps 30). If the source holds less than half of what it held at the last run, the job
fails and deletes nothing; `backup copy -accept-shrink` says the loss is right. A waveform object never changes, so one
that did is reported and its copy is left alone. `backup-verify` compares 200 random waveform objects every week.

**When a job fails.** The health service reads the CronJobs every minute, and what it finds is on the alarm board as a
medium alarm:

- the last run failed (after its retries);
- no run succeeded within the job's `openkaldera.org/max-age` annotation: 30 hours for the daily jobs, 3 hours for PostgreSQL,
  8 days for the weekly check. This also catches a job that is suspended or never starts;
- the CronJobs are gone, or could not be read for 30 minutes.

`backup-postgres` also fails when the newest base backup in the bucket is older than 30 hours or the newest WAL file older
than 2 hours, because then CloudNativePG itself has stopped backing up. An alarm clears after the next successful run.
To run a job now: `kubectl -n kaldera-platform create job --from=cronjob/backup-waveforms again`.

If the second store is off, nothing watches the PostgreSQL backups in the first one.

## PostgreSQL

The CloudNativePG cluster `kaldera-pg` (`deploy/data/postgres/cluster.yaml`) holds every service's database:
IAM, registry, events, the settings documents and the rest.

- **Base backup.** The `kaldera-pg-nightly` ScheduledBackup runs at 01:00 UTC.
- **WAL.** WAL is archived continuously, gzip-compressed, with up to 4 files in parallel.
- **Where.** Bucket `kaldera-pg-backup` on the in-cluster Ceph object store, through the `pg-backup` object
  user. The keys reach the cluster as the `pg-backup-s3` secret. The OpenStack profile points the backup at the
  cloud's object store instead and reads the keys from OpenBao at `objectstore/pg-backup`.
- **Retention.** 30 days (`retentionPolicy`). You can restore to any point in the last 30 days.
- **Replicas.** Three instances on three nodes with one synchronous standby. This survives a node loss. It does not
  protect against a bad write, which replicates at once.

Settings documents keep every version in their table, so an unwanted change is undone with a rollback, not a
restore. Each service's `GET /v1/settings/export` gives a JSON copy of its current documents.

## Object store

The waveform archive (`kaldera-waveforms`), registry attachments, segment files, station agent builds, Loki logs
and thermal rasters are buckets on the Ceph object store (`deploy/rook-ceph/object-store.yaml`).

- Data and metadata pools keep 3 replicas with host as the failure domain. This survives a host loss.
- `preservePoolsOnDelete` keeps the pools if the object store resource is deleted.
- The waveform archive is permanent. Nothing deletes from it except compaction, which removes objects nothing in
  the index points to.

Logs are not copied to the second store. On the OpenStack profile the buckets are in the cloud's object store and its own
durability applies.

## ClickHouse

ClickHouse (`deploy/data/clickhouse/clickhouse.yaml`) runs one replica on one 500 GiB volume. Old parts move to the
`cold` volume, an S3 bucket configured at `clickhouse/cold-s3`. Tiering moves data; it is not a copy.

It holds the waveform index, observations, the segment index and QC minutes. Two of these can be rebuilt without a
backup: the waveform index from the archive (`wavearchive reindex`), and the last 30 days of the segment index from
Kafka (`segment.meta.v1`).

## Kafka as a buffer

Kafka is not a backup. Its retention gives consumers time to catch up after an outage
(`deploy/strimzi/base/topics.yaml`):

| Topic | Retention |
|---|---|
| `waveform.mseed.v1`, `telemetry.v1` | 7 days |
| `segment.meta.v1`, `alerts.v1`, `ingest.dlq.v1`, `waveform.deadletter.v1` | 30 days |
| `asset.events.v1`, `fleet.rollout.v1`, `event.catalog.v1`, `resource.events.registry` | 90 days |
| `alert.activity.v1` | 1 year |
| `assessment.v1` | 10 years |

Topics are replicated 3 times. If the archiver or projector is down for longer than a topic's retention, data that
was not stored is lost. The health service raises an incident well before that.

Stations also buffer data while their uplink is down and send it when it returns.

## OpenBao

OpenBao runs 3 replicas with integrated Raft storage (`deploy/gitops/apps/openbao.yaml`). Losing it loses every secret in
it, including the IAM signing key and the database passwords. A snapshot is encrypted and useless without the unseal keys.
Nothing copies those: keep them offline, apart from the snapshots.

## Copies between regions

The national region runs one `federate` instance per observatory region (`platform/cmd/federate`). It pulls that
region's realtime waveforms over SeedLink into the national ingest. They then go through Kafka into the national
archive. So the national region holds a second copy of the streams each region federates, from the time federation
started. `FEDERATE_FROM_ALL=true` takes everything the source's SeedLink still holds on first start, not the
region's whole archive.

`federate inventory` copies each region's station inventory into the national registry. MirrorMaker 2 copies each
region's `resource.events.*` topics into the national Kafka. Neither copies databases, settings, segment files or logs.

There is no copy in the other direction, and nothing copies a region's archive older than its SeedLink buffer.

## Restore

Restore in this order after losing everything: OpenBao, PostgreSQL, the buckets, ClickHouse. Run the commands below in a
pod with the same environment as the matching CronJob, for example from
`kubectl create job --from=cronjob/backup-clickhouse restore --dry-run=client -o yaml` with `args` changed.

### OpenBao

1. Fetch the newest file under `openbao/` in the second store with any S3 client, and copy it to the first OpenBao pod.
2. In a new, initialised and unsealed OpenBao: `bao operator raft snapshot restore -force <file>`.
3. Unseal every node with the **old** cluster's unseal keys. The old root token works again.

### PostgreSQL

This recreates every service's database, from the last WAL or at a chosen time.

1. If the first store is lost as well, bring the bucket back: `backup restore` with the `backup-postgres` environment.
2. Stop the services that write: `kubectl -n kaldera-platform scale deployment --all --replicas=0`, with Argo CD's sync of
   the platform and data applications paused.
3. In `deploy/data/kustomization.yaml` turn on the `postgres/restore` component. To go back to before a bad write, set
   `recoveryTarget` in it, in UTC.
4. Delete the old cluster if it still exists. This also deletes its volumes, so be sure of the backup:
   `kubectl -n kaldera-data delete cluster kaldera-pg`.
5. Resume the sync of the data application and wait for `kubectl -n kaldera-data get cluster kaldera-pg` to report a healthy
   cluster.
6. Resume the platform's sync. Sign in, and check the latest events and settings.

Leave the component on afterwards: the new cluster writes to the folder `kaldera-pg-2`. For another restore, set the
source's `serverName` to that and the backup's to a new name.

### Buckets

`backup restore` copies back every object the bucket lacks. It never changes or deletes one, so it is safe to repeat. Then
`wavearchive reindex` makes sure that every waveform object is in the index.

### ClickHouse

1. Stop `projector`, `wavearchive` and `qc`, so that nothing creates or fills tables.
2. In an empty ClickHouse: `backup list`, then `backup clickhouse-restore latest` or a name from the list. ClickHouse
   refuses when a table already holds rows.
3. `wavearchive reindex` adds waveforms stored since the backup.
4. Services continue from where they last read in Kafka. To store again what was lost since the backup, move the consumer
   groups `wavearchive`, `projector` and `projector-segments` back while the services are stopped, one at a time:
   `kafka-consumer-groups.sh --group projector --all-topics --reset-offsets --to-datetime <time of the backup> --execute`.
   Data already stored are not stored twice.
5. Start the services again.

Without a backup, start `projector` to create the tables, then run `wavearchive reindex`. Observations and QC minutes older
than Kafka's retention are lost.

### Practise

`scripts/e2e/backup.sh` backs up, destroys and restores the archive, its index, ClickHouse and OpenBao in containers of its
own, in under a minute. The PostgreSQL procedure and the CronJobs have not been run on a cluster yet. Before relying on
them, restore into a test cluster, and repeat it every quarter.

## Not covered

- Kafka itself, beyond its retention.
- Logs, and persistent volumes of other workloads, such as Headscale's data volume.

See also [Federation](../architecture/federation.md) and [Secrets](secrets.md).
