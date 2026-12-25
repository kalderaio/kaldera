<!-- Translated from ../../operations/backups.md version 678e22f78c70 -->

# Pencadangan

Apa yang dicadangkan, cara menyalakan salinan kedua, dan cara memulihkannya. Ukuran dan pertumbuhan data ada di
[Pertumbuhan penyimpanan dan penskalaan](storage-and-scaling.md).

| Data | Di dalam kluster | Di penyimpanan kedua (jika dinyalakan) | Kehilangan terbesar jika penyimpanan pertama hilang |
|---|---|---|---|
| PostgreSQL | cadangan dasar setiap malam dan WAL terus-menerus, 30 hari | disalin setiap jam | sekitar satu jam |
| Arsip bentuk gelombang | 3 replika | disalin setiap hari, tiap hari data setelah disatukan oleh pemadatan | sekitar 4 hari |
| Lampiran registri, berkas segmen, raster termal, build agen | 3 replika | disalin setiap hari | satu hari |
| ClickHouse | tidak ada | cadangan penuh setiap minggu, perubahan setiap hari, 30 hari | satu hari |
| OpenBao | 3 replika | snapshot setiap hari, 30 hari | satu hari |

Kafka menyimpan bentuk gelombang 7 hari terakhir. Jika Kafka selamat, data hari-hari itu dapat disimpan lagi
([ClickHouse](#clickhouse-1), langkah 4). Tanpa penyimpanan kedua, kehilangan kluster Ceph berarti kehilangan arsip, data
dingin ClickHouse, dan cadangan PostgreSQL sekaligus.

## Penyimpanan kedua

Komponen `backup` (`deploy/k8s/components/backup`) menjalankan perintah `backup` sebagai CronJob. Komponen ini mati sampai
dinyalakan, karena hanya pengelola lokasi yang dapat memilih tujuannya: penyimpanan S3 apa pun di luar kluster Ceph ini,
sebaiknya di gedung lain.

1. Buat sebuah bucket di sana, dengan pembuatan versi atau kunci objek jika tersedia. Cadangan berisi data pribadi dan hash
   kata sandi; nyalakan enkripsi data tersimpan.
2. Simpan `endpoint` (host:port), `bucket`, `region`, `access-key`, dan `secret-key` di OpenBao pada `backup/s3`.
3. Izinkan job mengambil snapshot OpenBao:

   ```sh
   printf 'path "sys/storage/raft/snapshot" { capabilities = ["read"] }' | bao policy write backup -
   bao write auth/kubernetes/role/backup bound_service_account_names=backup-openbao \
     bound_service_account_namespaces=kaldera-platform policies=backup ttl=10m
   ```

   Job terhubung ke `openbao-active.openbao.svc`; nama ini harus tercantum di sertifikat OpenBao.
4. Aktifkan baris `../../components/backup` di overlay lokasi, di atas baris rilis, dan persempit aturan terakhir kebijakan
   jaringannya ke alamat penyimpanan itu. ClickHouse menulis sendiri ke penyimpanan itu, jadi pod-nya juga harus dapat
   menjangkaunya.
5. Jalankan setiap job sekali dan baca lognya:
   `kubectl -n kaldera-platform create job --from=cronjob/backup-waveforms first`.

Salinan pertama bentuk gelombang memindahkan seluruh arsip. Ini mungkin perlu lebih dari satu kali jalan; setiap kali
melanjutkan dari titik terakhir.

**Cara kerja penyalinan.** Objek baru disalin. Objek yang dihapus dari sumber tetap ada di salinan selama 30 hari (7 hari
untuk bucket PostgreSQL, yang sudah menyimpan 30 hari). Jika isi sumber kurang dari setengah isinya pada penyalinan
sebelumnya, job gagal dan tidak menghapus apa pun; `backup copy -accept-shrink` menyatakan bahwa penyusutan itu memang
benar. Objek bentuk gelombang tidak pernah berubah, jadi objek yang berubah dilaporkan dan salinannya dibiarkan.
`backup-verify` membandingkan 200 objek bentuk gelombang acak setiap minggu.

**Jika sebuah job gagal.** Layanan kesehatan membaca CronJob setiap menit, dan temuannya muncul di papan alarm sebagai
alarm tingkat sedang:

- proses terakhir gagal (setelah percobaan ulangnya);
- tidak ada proses yang berhasil dalam batas anotasi `openkaldera.org/max-age` milik job: 30 jam untuk job harian, 3 jam untuk
  PostgreSQL, 8 hari untuk pemeriksaan mingguan. Ini juga menangkap job yang ditangguhkan atau tidak pernah mulai;
- CronJob tidak ada, atau tidak dapat dibaca selama 30 menit.

`backup-postgres` juga gagal jika cadangan dasar terbaru di bucket lebih tua dari 30 jam atau berkas WAL terbaru lebih tua
dari 2 jam, karena itu berarti CloudNativePG sendiri berhenti mencadangkan. Alarm hilang setelah proses berikutnya berhasil.
Untuk menjalankan job sekarang: `kubectl -n kaldera-platform create job --from=cronjob/backup-waveforms again`.

Jika penyimpanan kedua tidak diaktifkan, tidak ada yang mengawasi cadangan PostgreSQL di penyimpanan pertama.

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

Log tidak disalin ke penyimpanan kedua. Pada profil OpenStack, bucket berada di penyimpanan objek milik cloud dan yang
berlaku adalah ketahanan data penyimpanan itu sendiri.

## ClickHouse

ClickHouse (`deploy/data/clickhouse/clickhouse.yaml`) menjalankan satu replika pada satu volume 500 GiB. Part lama
dipindahkan ke volume `cold`, yaitu bucket S3 yang dikonfigurasi di `clickhouse/cold-s3`. Tiering memindahkan data;
itu bukan salinan.

Isinya adalah indeks bentuk gelombang, observasi, indeks segmen, dan data QC per menit. Dua di antaranya dapat dibangun
kembali tanpa cadangan: indeks bentuk gelombang dari arsip (`wavearchive reindex`), dan 30 hari terakhir indeks segmen
dari Kafka (`segment.meta.v1`).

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

OpenBao menjalankan 3 replika dengan penyimpanan Raft terintegrasi (`deploy/gitops/apps/openbao.yaml`). Kehilangan OpenBao
berarti kehilangan semua rahasia di dalamnya, termasuk kunci penandatangan IAM dan kata sandi basis data. Snapshot
terenkripsi dan tidak berguna tanpa kunci unseal. Tidak ada yang menyalin kunci itu: simpan secara luring, terpisah dari
snapshot.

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

## Pemulihan

Setelah kehilangan semuanya, pulihkan dengan urutan ini: OpenBao, PostgreSQL, bucket, ClickHouse. Jalankan perintah di
bawah di pod dengan lingkungan yang sama seperti CronJob yang sesuai, misalnya dari
`kubectl create job --from=cronjob/backup-clickhouse restore --dry-run=client -o yaml` dengan `args` yang diubah.

### OpenBao

1. Ambil berkas terbaru di bawah `openbao/` di penyimpanan kedua dengan klien S3 apa pun, lalu salin ke pod OpenBao pertama.
2. Di OpenBao baru yang sudah diinisialisasi dan dibuka: `bao operator raft snapshot restore -force <berkas>`.
3. Buka setiap node dengan kunci unseal kluster **lama**. Token root yang lama berlaku kembali.

### PostgreSQL

Langkah ini membangun kembali basis data semua layanan, sampai WAL terakhir atau sampai waktu yang dipilih.

1. Jika penyimpanan pertama juga hilang, kembalikan bucket-nya: `backup restore` dengan lingkungan `backup-postgres`.
2. Hentikan layanan yang menulis: `kubectl -n kaldera-platform scale deployment --all --replicas=0`, dengan sinkronisasi
   Argo CD untuk aplikasi platform dan data dijeda.
3. Di `deploy/data/kustomization.yaml`, aktifkan komponen `postgres/restore`. Untuk kembali ke keadaan sebelum penulisan
   yang salah, atur `recoveryTarget` di dalamnya, dalam UTC.
4. Hapus kluster lama jika masih ada. Ini juga menghapus volumenya, jadi pastikan cadangannya ada:
   `kubectl -n kaldera-data delete cluster kaldera-pg`.
5. Lanjutkan sinkronisasi aplikasi data dan tunggu sampai `kubectl -n kaldera-data get cluster kaldera-pg` melaporkan kluster
   yang sehat.
6. Lanjutkan sinkronisasi platform. Masuk, lalu periksa peristiwa dan pengaturan terbaru.

Biarkan komponen itu tetap aktif sesudahnya: kluster baru menulis ke folder `kaldera-pg-2`. Untuk pemulihan berikutnya, atur
`serverName` sumber ke nama itu dan `serverName` cadangan ke nama baru.

### Bucket

`backup restore` menyalin kembali setiap objek yang tidak ada di bucket. Perintah ini tidak pernah mengubah atau menghapus
objek, sehingga aman diulang. Setelah itu, `wavearchive reindex` memastikan setiap objek bentuk gelombang ada di indeks.

### ClickHouse

1. Hentikan `projector`, `wavearchive`, dan `qc`, agar tidak ada yang membuat atau mengisi tabel.
2. Di ClickHouse yang kosong: `backup list`, lalu `backup clickhouse-restore latest` atau sebuah nama dari daftar itu.
   ClickHouse menolak jika sebuah tabel sudah berisi baris.
3. `wavearchive reindex` menambahkan bentuk gelombang yang disimpan setelah cadangan dibuat.
4. Layanan melanjutkan dari titik terakhir yang dibacanya di Kafka. Untuk menyimpan lagi yang hilang sejak cadangan dibuat,
   mundurkan grup konsumen `wavearchive`, `projector`, dan `projector-segments` satu per satu selagi layanannya berhenti:
   `kafka-consumer-groups.sh --group projector --all-topics --reset-offsets --to-datetime <waktu cadangan> --execute`.
   Data yang sudah tersimpan tidak disimpan dua kali.
5. Jalankan lagi layanannya.

Tanpa cadangan, jalankan `projector` untuk membuat tabel, lalu `wavearchive reindex`. Observasi dan data QC per menit yang
lebih lama daripada masa simpan Kafka hilang.

### Latihan

`scripts/e2e/backup.sh` mencadangkan, menghancurkan, dan memulihkan arsip, indeksnya, ClickHouse, dan OpenBao di kontainernya
sendiri, dalam waktu kurang dari satu menit. Prosedur PostgreSQL dan CronJob belum pernah dijalankan di kluster. Sebelum
mengandalkannya, lakukan pemulihan ke kluster uji, dan ulangi setiap triwulan.

## Yang tidak tercakup

- Kafka itu sendiri, di luar masa simpannya.
- Log, dan volume persisten milik beban kerja lain, seperti volume data Headscale.

Lihat juga [Federasi](../architecture/federation.md) dan [Rahasia](secrets.md).
