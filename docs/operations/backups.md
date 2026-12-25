# Backups

What the repository backs up, how, and what it leaves to the operator. Sizes and growth are in
[Storage growth and scaling](storage-and-scaling.md).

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

The repository has no restore procedure or restore test. Restore with CloudNativePG's own recovery bootstrap into a
new cluster.

Settings documents keep every version in their table, so an unwanted change is undone with a rollback, not a
restore. Each service's `GET /v1/settings/export` gives a JSON copy of its current documents.

## Object store

The waveform archive (`kaldera-waveforms`), registry attachments, segment files, station agent builds, Loki logs
and thermal rasters are buckets on the Ceph object store (`deploy/rook-ceph/object-store.yaml`).

- Data and metadata pools keep 3 replicas with host as the failure domain. This survives a host loss.
- `preservePoolsOnDelete` keeps the pools if the object store resource is deleted.
- The waveform archive is permanent. Nothing deletes from it except compaction, which removes objects nothing in
  the index points to.

Nothing in the repository copies these buckets to a second site. There is no versioning, lifecycle rule or
multisite replication. A lost Ceph cluster loses the archive, unless the site copies it by other means. On the
OpenStack profile the buckets are in the cloud's object store and its own durability applies.

## ClickHouse

ClickHouse (`deploy/data/clickhouse/clickhouse.yaml`) runs one replica on one 500 GiB volume. Old parts move to the
`cold` volume, an S3 bucket configured at `clickhouse/cold-s3`. Tiering moves data; it is not a copy.

Nothing backs ClickHouse up. It holds the waveform index, observations, the segment index and QC minutes.
`segment.meta.v1` keeps 30 days in Kafka, so the segment index can be rebuilt by replaying it. No tool in the
repository rebuilds the waveform index from the archive bucket.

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

OpenBao runs 3 replicas with integrated Raft storage (`deploy/gitops/apps/openbao.yaml`). Nothing in the repository
takes Raft snapshots or copies the unseal keys. Losing OpenBao loses every secret in it, including the IAM signing
key and the database passwords. Take snapshots outside the platform and keep the unseal keys offline.

## Copies between regions

The national region runs one `federate` instance per observatory region (`platform/cmd/federate`). It pulls that
region's realtime waveforms over SeedLink into the national ingest. They then go through Kafka into the national
archive. So the national region holds a second copy of the streams each region federates, from the time federation
started. `FEDERATE_FROM_ALL=true` takes everything the source's SeedLink still holds on first start, not the
region's whole archive.

`federate inventory` copies each region's station inventory into the national registry. MirrorMaker 2 copies each
region's `resource.events.*` topics into the national Kafka. Neither copies databases, settings, segment files or logs.

There is no copy in the other direction, and nothing copies a region's archive older than its SeedLink buffer.

## Not covered

- Restore drills and restore runbooks.
- ClickHouse backups.
- Off-site copies of the object store, including the waveform archive.
- OpenBao snapshots.
- Kafka itself, beyond its retention.
- Persistent volumes of other workloads, such as Headscale's data volume.

See also [Federation](../architecture/federation.md) and [Secrets](secrets.md).
