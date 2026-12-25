<!-- Translated from ../../operations/backups.md version e62f6c711bd9 -->

# Pencadangan

Apa yang dicadangkan oleh repositori ini, bagaimana caranya, dan apa yang diserahkan kepada operator. Ukuran dan
pertumbuhan data ada di [Pertumbuhan penyimpanan dan penskalaan](storage-and-scaling.md).

## PostgreSQL

Kluster CloudNativePG `kaldera-pg` (`deploy/data/postgres/cluster.yaml`) menyimpan basis data semua layanan: IAM,
registri, peristiwa, dokumen pengaturan, dan lainnya.

- **Cadangan dasar.** ScheduledBackup `kaldera-pg-nightly` berjalan pada pukul 01:00 UTC.
- **WAL.** WAL diarsipkan terus-menerus, dikompresi dengan gzip, hingga 4 berkas secara paralel.
- **Tempat.** Bucket `kaldera-pg-backup` di penyimpanan objek Ceph di dalam kluster, melalui pengguna objek
  `pg-backup`. Kuncinya sampai ke kluster sebagai secret `pg-backup-s3`. Profil OpenStack mengarahkan cadangan ke
  penyimpanan objek milik cloud dan membaca kuncinya dari OpenBao di `objectstore/pg-backup`.
- **Masa simpan.** 30 hari (`retentionPolicy`). Anda dapat memulihkan ke titik waktu mana pun dalam 30 hari terakhir.
- **Replika.** Tiga instance di tiga node dengan satu standby sinkron. Susunan ini bertahan jika satu node hilang,
  tetapi tidak melindungi dari penulisan yang salah, karena penulisan itu langsung direplikasi.

Repositori ini tidak memiliki prosedur pemulihan maupun pengujian pemulihan. Lakukan pemulihan dengan bootstrap
pemulihan bawaan CloudNativePG ke kluster baru.

Dokumen pengaturan menyimpan setiap versi di tabelnya, sehingga perubahan yang tidak diinginkan dibatalkan dengan
kembali ke versi sebelumnya, bukan dengan memulihkan cadangan. `GET /v1/settings/export` pada setiap layanan
memberikan salinan JSON dari dokumennya yang sedang berlaku.

## Penyimpanan objek

Arsip bentuk gelombang (`kaldera-waveforms`), lampiran registri, berkas segmen, build agen stasiun, log Loki, dan
raster termal adalah bucket di penyimpanan objek Ceph (`deploy/rook-ceph/object-store.yaml`).

- Pool data dan metadata menyimpan 3 replika dengan host sebagai domain kegagalan. Susunan ini bertahan jika satu host
  hilang.
- `preservePoolsOnDelete` mempertahankan pool jika sumber daya penyimpanan objek dihapus.
- Arsip bentuk gelombang bersifat permanen. Tidak ada yang menghapus isinya kecuali pemadatan, yang menghapus objek
  yang tidak lagi dirujuk oleh apa pun di indeks.

Tidak ada apa pun di repositori ini yang menyalin bucket-bucket tersebut ke lokasi kedua. Tidak ada pembuatan versi
objek, aturan siklus hidup, atau replikasi multisite. Jika kluster Ceph hilang, arsipnya ikut hilang, kecuali lokasi
tersebut menyalinnya dengan cara lain. Pada profil OpenStack, bucket berada di penyimpanan objek milik cloud dan yang
berlaku adalah ketahanan data penyimpanan itu sendiri.

## ClickHouse

ClickHouse (`deploy/data/clickhouse/clickhouse.yaml`) menjalankan satu replika pada satu volume 500 GiB. Part lama
dipindahkan ke volume `cold`, yaitu bucket S3 yang dikonfigurasi di `clickhouse/cold-s3`. Tiering memindahkan data;
itu bukan salinan.

Tidak ada yang mencadangkan ClickHouse. Isinya adalah indeks bentuk gelombang, observasi, indeks segmen, dan data QC
per menit. `segment.meta.v1` menyimpan 30 hari di Kafka, sehingga indeks segmen dapat dibangun kembali dengan memutar
ulang topik itu. Tidak ada alat di repositori ini yang membangun kembali indeks bentuk gelombang dari bucket arsip.

## Kafka sebagai penyangga

Kafka bukan cadangan. Masa simpannya memberi consumer waktu untuk mengejar ketertinggalan setelah gangguan
(`deploy/strimzi/base/topics.yaml`):

| Topik | Masa simpan |
|---|---|
| `waveform.mseed.v1`, `telemetry.v1` | 7 hari |
| `segment.meta.v1`, `alerts.v1`, `ingest.dlq.v1`, `waveform.deadletter.v1` | 30 hari |
| `asset.events.v1`, `fleet.rollout.v1`, `event.catalog.v1`, `resource.events.registry` | 90 hari |
| `alert.activity.v1` | 1 tahun |
| `assessment.v1` | 10 tahun |

Topik direplikasi 3 kali. Jika pengarsip atau projector mati lebih lama daripada masa simpan sebuah topik, data yang
belum disimpan akan hilang. Layanan kesehatan membuka insiden jauh sebelum itu terjadi.

Stasiun juga menyangga data selama uplink-nya terputus dan mengirimkannya setelah tersambung kembali.

## OpenBao

OpenBao menjalankan 3 replika dengan penyimpanan Raft terintegrasi (`deploy/gitops/apps/openbao.yaml`). Tidak ada apa
pun di repositori ini yang mengambil snapshot Raft atau menyalin kunci unseal. Kehilangan OpenBao berarti kehilangan
semua rahasia di dalamnya, termasuk kunci penandatangan IAM dan kata sandi basis data. Ambil snapshot di luar platform
dan simpan kunci unseal secara luring.

## Salinan antarwilayah

Wilayah nasional menjalankan satu instance `federate` untuk setiap wilayah observatorium (`platform/cmd/federate`).
Instance itu menarik bentuk gelombang waktu nyata wilayah tersebut melalui SeedLink ke ingest nasional. Data kemudian
mengalir melalui Kafka ke arsip nasional. Dengan demikian, wilayah nasional menyimpan salinan kedua dari aliran yang
difederasikan setiap wilayah, sejak federasi dimulai. `FEDERATE_FROM_ALL=true` mengambil semua yang masih disimpan
SeedLink sumber saat pertama kali dijalankan, bukan seluruh arsip wilayah itu.

`federate inventory` menyalin inventaris stasiun setiap wilayah ke registri nasional. MirrorMaker 2 menyalin topik
`resource.events.*` setiap wilayah ke Kafka nasional. Keduanya tidak menyalin basis data, pengaturan, berkas segmen,
atau log.

Tidak ada salinan ke arah sebaliknya, dan tidak ada yang menyalin arsip wilayah yang lebih lama daripada penyangga
SeedLink-nya.

## Yang tidak tercakup

- Latihan pemulihan dan buku pedoman operasi untuk pemulihan.
- Cadangan ClickHouse.
- Salinan penyimpanan objek di luar lokasi, termasuk arsip bentuk gelombang.
- Snapshot OpenBao.
- Kafka itu sendiri, di luar masa simpannya.
- Volume persisten milik beban kerja lain, seperti volume data Headscale.

Lihat juga [Federasi](../architecture/federation.md) dan [Rahasia](secrets.md).
