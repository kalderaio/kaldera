<!-- Translated from ../../operations/storage-and-scaling.md version c0876156a6d3 -->

# Pertumbuhan penyimpanan, skala, dan ketersediaan

## Pertumbuhan penyimpanan

Apa yang bertambah, di mana, dan cara menyediakan ruang. Aturan yang mengikat semuanya: setiap penyimpanan di belakang
Kafka adalah catatan resminya, dan Kafka harus menyimpan data lebih lama daripada gangguan terpanjang pada consumer yang
menyalinnya ke sana.

### Arsip gelombang (penyimpanan objek, indeks di ClickHouse)

- **Apa yang bertambah.** Objek di bucket arsip (`kaldera-waveforms`), satu per aliran dan hari setelah pemadatan malam,
  dan satu baris `waveform_index` per rekaman. Tidak ada yang pernah dihapus: arsip bersifat permanen.
- **Cara penulisannya.** `ARCHIVE_BACKEND` memilih berkas SDS (pengembangan, satu node) atau S3 dengan indeks ClickHouse
  (kluster); pengarsip, dataselect, ekspor, dan series semuanya membaca melalui antarmuka yang sama. Objek tidak dapat
  diubah: setiap flush (setiap 30 s atau 20.000 rekaman pada S3) menulis satu objek per aliran, dengan kunci dari jalur
  SDS, awal rekaman pertama, dan hash isinya
  (`waveforms/2026/XX/STN01/HHZ.D/XX.STN01.00.HHZ.D.2026.331/20261127T050000.000000000Z-<hash>.mseed3`), sehingga batch
  yang diputar ulang menulis kunci dan byte yang sama. Penulisan lebih dahulu menanyakan ke indeks rekaman mana yang
  sudah ada (identitas sama: duplikat, dilewati; awal dan jumlah cuplikan sama tetapi CRC berbeda: konflik, disimpan dan
  dihitung), lalu menulis objeknya, menyisipkan baris indeks (ReplacingMergeTree berdasarkan identitas, dibaca dengan
  `FINAL`), dan baru setelah itu melakukan commit offset Kafka. Pembacaan mengambil setiap bagian objek yang
  bersambungan dengan satu ranged GET. Karena itu arsip tertinggal dari waktu nyata paling lama satu flush; SeedLink
  tidak. Pemadatan malam (`wavearchive compact`) menulis ulang setiap hari yang sudah ditutup sebagai satu objek yang
  kuncinya berasal dari isinya, mengarahkan indeks ke objek itu, dan hanya menghapus objek yang tidak lagi dirujuk oleh
  baris indeks mana pun, sehingga flush yang melewati tengah malam tetap ada sampai kedua harinya dipadatkan. Dengan
  `KALDERA_ENV=production`, TLS ke penyimpanan objek wajib dipakai.
- **Memperluas.** Bucket tumbuh bersama penyimpanan objek. Tambahkan kapasitas di sana (OSD Ceph, atau kuota cloud yang
  lebih besar); tidak ada yang berubah di platform.
- **Penulis.** `wavearchive` adalah Deployment dengan dua replika dan sebuah PodDisruptionBudget. Kedua replika berbagi
  grup consumer `wavearchive`, sehingga masing-masing menyimpan partisi `waveform.mseed.v1` yang ditugaskan kepadanya.
  Sebuah pod hanya memegang batch yang belum di-commit, dan Kafka memutar ulang batch itu setelah crash. Rekaman diberi
  kunci menurut aliran, sehingga satu aliran punya satu penulis, kecuali sesaat selama rebalance atau pembaruan
  bertahap. Jika saat itu dua penulis menyimpan rekaman yang sama, indeks menyimpan satu baris untuknya, dan pemadatan
  kemudian menghapus objek yang tidak dirujuk apa pun. Tambahkan replika untuk menaikkan throughput, paling banyak
  sejumlah 24 partisi topik itu. `GET /v1/watermarks` membaca indeks bersama, sehingga setiap replika melaporkan setiap
  aliran yang tersimpan dalam sehari terakhir.
- **Pembaca.** `fdsnws` membaca bucket dan indeks, dan skalanya diatur sendiri secara terpisah.
- **Beralih dari StatefulSet.** ArgoCD tidak melakukan prune. Setelah sinkronisasi pertama dengan Deployment, hapus
  StatefulSet lama setelah Deployment berstatus Ready ([Daftar periksa bootstrap](deployment.md#daftar-periksa-bootstrap)).
  Menjalankan keduanya untuk sementara waktu aman.
- **Skema.** Migrasi indeks berjalan bersama semua migrasi ClickHouse lainnya di Job PreSync `projector-migrate`.
  Replika berjalan dengan `CLICKHOUSE_MIGRATE=check` dan menunggu sampai Job itu menerapkannya; jika tidak diisi (stack
  lokal), replika menerapkannya sendiri saat mulai.
- **Objek yatim.** Objek yang disimpan penulis tetapi tidak pernah diindeks (crash, dua penulis sekaligus) dihapus oleh
  `wavearchive-compact` setelah umurnya lebih dari satu jam.

### ClickHouse

| Tabel | Bertambah sebanyak | Masa simpan bawaan | Bawaan: pindah ke cold setelah |
|---|---|---|---|
| `waveform_index` | satu baris per rekaman gelombang | disimpan terus | 180 hari |
| `observations` | satu baris per pembacaan telemetri | disimpan terus | 90 hari |
| `segment_index` | satu baris per berkas segmen | disimpan terus | 365 hari |
| `qc_minute` | satu baris per aliran dan menit | 400 hari | 30 hari |
| `qc_soh` | satu baris per blok status | 400 hari | 30 hari |
| `qc_psd` | satu baris per kanal seismik dan setengah jam | 400 hari | 30 hari |

- **Penjenjangan.** Kebijakan penyimpanan `default` (`deploy/data/clickhouse/clickhouse.yaml`) memiliki volume `hot`,
  yaitu disk lokal, dan volume `cold`, yaitu bucket S3 di belakang cache lokal 20 GiB. Part berpindah ke `cold` ketika
  TTL tabelnya menentukan demikian, atau ketika disk hot terisi 90%. URL dan kunci bucket ada di OpenBao pada
  `clickhouse/cold-s3` (`endpoint` adalah URL lengkap dengan bucket dan prefiks, ditambah `access-key` dan
  `secret-key`), dan sampai ke pod melalui ExternalSecret `clickhouse-cold-s3`. Buat bucket itu lebih dahulu. Di server
  tanpa volume `cold`, seperti stack lokal, semuanya tetap di disk lokal.
- **Masa simpan adalah pengaturan.** Nilai bawaan dalam tabel adalah keputusan platform untuk setiap lokasi: rekaman
  disimpan terus dan data turunan disimpan 400 hari. Migrasi hanya memberi TTL, yaitu penghapusan setelah 400 hari,
  kepada tabel QC (`qc_minute`, `qc_soh`, `qc_psd`), sehingga ukurannya sudah terbatas sebelum job masa simpan pertama
  kali berjalan. CronJob `clickhouse-retention` (`projector retention`, setiap malam) menetapkan TTL setiap tabel, baik
  pemindahan ke cold maupun penghapusan, dari nilai bawaan di `platform/internal/clickhouse/retention.go` dan dari
  ConfigMap `clickhouse-retention`, yang di-patch oleh sebuah lokasi di overlay-nya:
  `RETENTION_COLD_DAYS: "observations=30"` dan `RETENTION_DELETE_DAYS: "qc_minute=730"`. Gunakan daftar `table=days`,
  dan 0 untuk tidak pernah. TTL hanya diubah ketika kebijakannya berubah, karena ClickHouse kemudian menghitungnya ulang
  untuk setiap part yang ada (mutasi di latar belakang). Untuk langsung menerapkan perubahan, jalankan
  `kubectl create job --from=cronjob/clickhouse-retention retention-now`.
- **Memperluas disk hot.** Naikkan ukuran di templat volume claim `data`. Operator memperbesar PVC selagi ClickHouse
  berjalan, jika storage class mengizinkan perluasan. Pengecilan tidak dimungkinkan.
- **Menambah replika di kemudian hari.** Pasang ClickHouse Keeper (tiga node, dengan `ClickHouseKeeperInstallation` dari
  operator Altinity) dan arahkan instalasi ke sana. Kemudian tambahkan migrasi yang membuat ulang setiap tabel sebagai
  `Replicated*MergeTree` dengan nama baru, menyalin datanya (`INSERT INTO new SELECT * FROM old`, satu partisi setiap
  kali), mengalihkan kode ke nama baru pada rilis berikutnya, dan menghapus tabel lama pada rilis sesudahnya lagi. Ini
  mengikuti aturan expand dan contract untuk migrasi: `RENAME` dan `DROP` ditolak kecuali diizinkan. Terakhir, atur
  `replicasCount: 2`.
- **Menambah shard di kemudian hari.** Hanya setelah ada replika, dan hanya ketika satu node tidak mampu menampung data
  hot. Shard memerlukan tabel `Distributed` di depan setiap tabel yang di-shard dan sebuah kunci sharding (`sid` untuk
  indeks gelombang dan QC, `station_id` untuk observasi). Naikkan `shardsCount`. Data yang sudah ada tetap di shard
  pertama kecuali disalin.

### Kafka

- **Apa yang bertambah.** Volume broker, sebesar masa simpan topik dikalikan replikasi (3). Tidak ada yang mengatur
  `retention.bytes`, sehingga disk yang penuh tidak pernah diatasi dengan membuang data yang belum diarsipkan.
- **Masa simpan dan arsip.** `waveform.mseed.v1` dan `telemetry.v1` menyimpan 7 hari. Rekaman sampai ke bucket dan
  ClickHouse dalam satu flush (30 s untuk arsip), dan hanya offset yang sudah di-commit yang dihitung. Gangguan
  wavearchive atau projector yang lebih lama dari 7 hari menghilangkan data, sehingga layanan kesehatan memberi
  peringatan jauh sebelum itu (lihat di bawah). `segment.meta.v1` menyimpan 30 hari, sehingga indeks segmen dapat
  dibangun ulang dengan memutar ulang topik itu.
- **Peringatan lag.** Layanan kesehatan mengubah grup consumer yang tertinggal menjadi insiden di lapisan aliran (jenis
  `consumer-group`), yang dikirim kepada pemilik lapisan itu seperti insiden lainnya. Sebuah grup boleh tertinggal
  paling lama sebesar batasnya, diukur sebagai waktu pada laju tulis topik, dan tidak pernah lebih dari setengah masa
  simpan topik. Pesan yang dihapus karena masa simpannya habis sebelum dibaca grup selalu membuka insiden, dan halaman
  Aliran peristiwa menampilkan jumlahnya. Batas diatur dalam konfigurasi kesehatan:
  `"kafka_lag": {"after": "15m", "groups": {"wavearchive": "10m", "scratch-tool": "off"}}` (bawaan 15 menit; `off`
  mengabaikan sebuah grup). Batas yang bukan durasi menghentikan layanan saat mulai.
- **Disk.** Naikkan `size` di KafkaNodePool `brokers`. Strimzi memperbesar PVC tanpa menghentikan layanan jika storage
  class mengizinkan perluasan. Pengecilan ditolak. Anda juga dapat menambahkan volume JBOD (`id` baru), dan Strimzi
  menambahkannya ke broker.
- **Broker.** Cruise Control diaktifkan di sumber daya Kafka. Naikkan `replicas` di pool `brokers`, lalu pindahkan
  partisi ke broker baru dengan `KafkaRebalance` dalam mode `add-brokers`, periksa usulannya, dan setujui
  (`deploy/strimzi/examples/kafka-rebalance.yaml`). Sebelum menghapus broker, kosongkan lebih dahulu dengan
  `remove-brokers`. Strimzi juga dapat menjalankan rebalance ini sendiri (`cruiseControl.autoRebalance`); itu belum
  diaktifkan.
- **Partisi.** Anda dapat menambah partisi, tetapi hal ini memindahkan kunci antarpartisi, sehingga urutan rekaman
  sebuah aliran berubah untuk sesaat. Hal ini juga mengubah partisi pengarsip dan seedlink tempat sebuah aliran berada.
  Tambahkan pada jam sepi, dan hanya untuk menaikkan batas atas jumlah consumer.

### PostgreSQL (CloudNativePG)

- **Apa yang bertambah.** Basis data bidang kendali (registri, peristiwa, audit IAM, fleet, heartbeat perangkat), WAL,
  dan cadangan di bucket cadangan.
- **Bentuk.** Tiga instans di tiga node, dengan satu standby sinkron. Operator memelihara PodDisruptionBudget: satu
  replika boleh dikeluarkan setiap kali, dan primary tidak pernah. Sebelum Anda men-drain node milik primary, jalankan
  `kubectl cnpg promote kaldera-pg <other instance>`; jika tidak, drain akan menunggu. Pembaruan memulai ulang replika
  lebih dahulu, lalu melakukan switchover (`primaryUpdateMethod: switchover`).
- **Disk.** Naikkan `storage.size` atau `walStorage.size`. Dengan `resizeInUseVolumes`, operator memperbesar PVC yang
  sedang dipakai jika storage class mengizinkan perluasan.
- **Cadangan.** Cadangan dasar dibuat setiap malam dan WAL diarsipkan terus-menerus ke bucket cadangan. Keduanya
  disimpan 30 hari (`retentionPolicy`). Rentang waktu yang dapat Anda pulihkan adalah 30 hari terakhir.
- **Device dan registri.** Layanan device menyimpan keadaan yang diinginkan, heartbeat, dan laporan gateway di
  `device_desired`, `device_heartbeats`, dan `device_gateways`; penulisan keadaan yang diinginkan menaikkan versinya
  dalam pernyataan yang sama, dan heartbeat atau laporan yang terlambat tidak pernah menimpa yang lebih baru. Registri
  menyimpan seluruh dokumen jaringannya sebagai satu baris JSONB (`registry_document`): sebuah penulisan mengambil kunci
  baris, menerapkan perubahan, memvalidasi seluruh dokumen, dan menambahkan entri log perubahan yang berantai, dan
  setiap replika memeriksa versinya sebelum melayani dari cache-nya. Isi lampiran ada di penyimpanan objek (bucket
  `kaldera-registry`, kunci `blobs/<sha256>`), ditulis sebelum catatan yang merujuknya. Tanpa URL basis data, keduanya
  beralih ke berkas untuk satu replika; `KALDERA_ENV=production` menolak hal itu (dan, untuk registri, apa pun selain
  `REGISTRY_BLOBS=s3`).
- **Pelaporan.** Operator juga membuat `kaldera-pg-ro` (hanya replika) dan `kaldera-pg-r` (instans mana pun). Arahkan
  pelaporan dan kueri baca-saja yang berat ke `-ro`, dengan peran baca-saja, agar tidak pernah membebani primary.

### Loki

Log disimpan 30 hari (`limits_config.retention_period` di `deploy/gitops/apps/loki.yaml`). Compactor menghapus chunk dan
indeks dari bucket `kaldera-logs` dua jam setelah menandainya. Hanya satu replika yang menjalankannya pada satu waktu.
Volume lokal hanya berisi WAL dan berkas kerja compactor, sehingga yang bertambah adalah bucket. Untuk menyimpan log
lebih lama, naikkan `retention_period`. Untuk masa simpan yang lebih pendek pada aliran log yang ramai, gunakan
`retention_stream`.

### Perkiraan ukuran

Per stasiun dan tahun, sebelum replikasi di penyimpanan objek atau Ceph. Asumsi:

- Tiga komponen (seismometer broadband).
- Kompresi Steim-2 sekitar 1,5 byte per cuplikan (lokasi yang tenang terkompresi lebih baik, yang berderau lebih buruk).
- Satu rekaman miniSEED per detik data.
- 20 kanal telemetri yang dibaca sekali semenit.
- Satu blok kondisi alat per menit.

Ukur data Anda sendiri dan ganti angka-angka ini. Ukuran indeks dan QC berasal dari `system.parts` di ClickHouse, dan
ukuran arsip dari `GET /api/wavearchive/v1/usage`.

| Data | Tempat | 20 Hz | 50 Hz | 100 Hz | 200 Hz | Disimpan |
|---|---|---|---|---|---|---|
| Gelombang mentah (3 kanal) | penyimpanan objek | 3 GB | 7 GB | 14 GB | 28 GB | selalu |
| Indeks gelombang | ClickHouse | 2 GB | 2 GB | 2 GB | 2 GB | selalu (cold setelah 180 hari) |
| Gelombang di Kafka (7 hari × 3 replika) | broker | 0,4 GB | 0,8 GB | 1,5 GB | 3 GB | 7 hari |
| Menit QC | ClickHouse | 0,1 GB | 0,1 GB | 0,1 GB | 0,1 GB | 400 hari |
| Observasi telemetri | ClickHouse | 0,1 GB | 0,1 GB | 0,1 GB | 0,1 GB | selalu (cold setelah 90 hari) |
| Kondisi alat | ClickHouse | 0,01 GB | 0,01 GB | 0,01 GB | 0,01 GB | 400 hari |

Beberapa angka tidak bergantung pada laju cuplik:

- Indeks bertambah menurut jumlah rekaman, bukan cuplikan. Rekaman yang lebih panjang memperkecilnya secara sebanding.
- Data segmen adalah tambahan: penerima GNSS pada 30 s menambah sekitar 0,4 GB RINEX setahun, dan kamera yang mengambil
  satu gambar 300 kB setiap sepuluh menit menambah sekitar 16 GB.
- Log dihitung untuk seluruh kluster, bukan per stasiun. Pada tingkat INFO, ukurannya beberapa GB di bucket selama 30
  hari penyimpanan.
- PostgreSQL bertambah jauh di bawah 1 GB setahun untuk jaringan dengan puluhan stasiun.

## Skala dan ketersediaan

Setiap beban kerja platform menjalankan sedikitnya dua replika, diluncurkan satu pod setiap kali (`maxUnavailable: 0`),
memiliki PodDisruptionBudget `minAvailable: 1`, dan mengutamakan penempatan replikanya di node yang berbeda (penyebaran
menurut hostname yang ditambahkan ke setiap Deployment di `deploy/k8s/base/kustomization.yaml`) serta di zona yang
berbeda jika node memiliki `topology.kubernetes.io/zone` (availability zone OpenStack). Karena itu, drain node atau
rilis tidak pernah membuat sebuah layanan kehilangan semua replikanya.

**Penghentian yang tertib.** Layanan Go tetap berjalan selama `SHUTDOWN_DRAIN_DELAY` (10 s) setelah SIGTERM sambil
melaporkan diri tidak siap, lalu menyelesaikan permintaan yang tersisa paling lama `SHUTDOWN_TIMEOUT` (25 s), di dalam
`terminationGracePeriodSeconds` 40 s. nginx milik konsol dan OpenFGA, yang langsung berhenti saat menerima SIGTERM,
menunggu 10 s dalam sleep `preStop`. Aplikasi yang memakai pemilihan pemimpin tidak menerima lalu lintas Service; saat
menerima SIGTERM, aplikasi itu melepaskan Lease-nya, dan standby mengambil alih dalam dua detik.

### Apa yang diperbanyak, dan berdasarkan apa

| Jenis | Beban kerja | Sinyal | Batas |
|---|---|---|---|
| API tanpa keadaan | console, dataapi, fdsnws, events, ingest, iam, openfga, registry, device, fleet, logs, access, planner, broadcast, deformation, twin, aviation, obslog, lahar, gas, alarms, live | CPU kontainer layanan pada 70% (HPA, `autoscaling/v2`); juga memori pada 80% untuk dataapi dan fdsnws | sedikitnya 2; paling banyak 3 sampai 8 (`deploy/k8s/base/autoscaling/hpa.yaml`) |
| Grup consumer Kafka | projector (grup `projector`, `projector-segments`) | lag consumer (ScaledObject KEDA): 5000 baris telemetri atau 500 catatan segmen per replika | 2 sampai 6, di bawah 24 partisi `telemetry.v1` |
| Grup consumer Kafka | wavearchive (grup `wavearchive`) | lag consumer (ScaledObject KEDA): 20000 rekaman per replika | 2 sampai 8, di bawah 24 partisi `waveform.mseed.v1` |
| Dengan pemilihan pemimpin (aktif dan standby) | detector, mlpicker, magnitude, locator, classifier, rsam, spectral, qc, health | tidak ada: satu replika bekerja dan satu bersiaga | 2 replika, tetap |
| Tetap | seedlink (2) | tidak ada | dinaikkan oleh mode krisis |

Penambahan replika bereaksi dalam satu menit dan paling banyak melipatduakan jumlahnya setiap 30 s. Pengurangan menunggu
lima menit, lalu menghapus satu pod per menit. metrics-server (CPU dan memori) dan KEDA (lag) adalah aplikasi ArgoCD di
gelombang -2, dicerminkan seperti chart lainnya. KEDA membaca lag dengan pengguna Kafka-nya sendiri, `keda`, yang hanya
boleh melakukan describe pada tiga grup itu dan topiknya ([Kafka](#kafka)): kedua ScaledObject memakai
TriggerAuthentication `kafka-keda`, dengan CA dari `kafka-cluster-ca` serta sertifikat dan kunci dari `kafka-user-keda`.

Aplikasi platform mengabaikan jumlah replika yang ditulis oleh `kube-controller-manager` (`ignoreDifferences` dengan
`managedFieldsManagers`, dan `RespectIgnoreDifferences`), sehingga ArgoCD tidak melaporkan maupun mengembalikan nilai
yang diatur oleh HPA dan KEDA. `replicas:` di Git adalah jumlah awal, dan tetap menjadi acuan untuk Deployment tanpa
autoscaler.

Migrasi ClickHouse berjalan sekali, dari Job PreSync `projector-migrate`. projector, qc, dan wavearchive berjalan dengan
`CLICKHOUSE_MIGRATE=check`, sehingga replikanya tidak pernah melakukan migrasi pada saat yang sama. ClickHouse tidak
memiliki kunci (lock).

### Beban kerja dengan pemilihan pemimpin: mengapa tidak diperbanyak

Aplikasi-aplikasi ini melakukan pekerjaan yang harus terjadi satu kali: mengirim peristiwa yang terdeteksi, menulis
magnitudo, origin, atau klasifikasi, menerbitkan menit RSAM, menyimpan menit QC, mengirim webhook insiden. Dua replika
akan melakukannya dua kali. Beberapa di antaranya juga memerlukan semua stasiun sekaligus, misalnya untuk koinsidensi
jaringan dan asosiasi fase. Karena itu setiap pasangan memilih pemimpin dengan Lease Kubernetes yang dinamai menurut
beban kerjanya. Pemilihan ini ada di `platform/internal/lease` untuk Go dan `kaldera.lease` untuk Python, dengan akun
layanan dan perannya di `deploy/k8s/base/leader-election`. Pemimpin memperbarui Lease setiap 5 s. Standby mengambil alih
15 s setelah pembaruan terakhir yang dilihatnya (crash), atau dalam 2 s setelah Lease dilepaskan (pembaruan bertahap).
Pemimpin yang tidak dapat menjangkau server API selama 10 s berhenti bertindak sebelum yang lain boleh mulai. Standby
tetap siap pakai, sehingga pengambilalihan berlangsung cepat:

- detector: kedua replika membaca SeedLink dan menjalankan STA/LTA, sehingga filter dan LTA milik standby sudah stabil.
  Hanya pemimpin yang mengirim.
- mlpicker: keduanya menampung komponen setiap stasiun di buffer. Hanya pemimpin yang menjalankan PhaseNet, sehingga
  standby memakai sedikit CPU. Peristiwa yang masih diasosiasikan pada saat pengambilalihan akan hilang, dan detector
  menutupinya.
- magnitude, locator, classifier: keduanya mengikuti aliran perubahan katalog sehingga tetap siap. Pemimpin baru lebih
  dahulu mengejar rentang waktu yang mungkin terlewat: pengisian susulan yang dikonfigurasi ketika pertama kali
  memimpin, selanjutnya satu jam terakhir.
- rsam, spectral: pemimpin baru melanjutkan dari menit yang tersimpan, atau menghitung ulang satu jam terakhir. Arsip
  menyimpan rekaman yang identik satu kali.
- qc: setiap replika membaca semua partisi `waveform.mseed.v1` tanpa grup consumer, mulai dari beberapa menit ke
  belakang, sehingga keduanya memegang menit dan flag setiap aliran dan masing-masing dapat menjawab `/v1/qc/streams`.
  Hanya pemimpin yang menyimpan. Standby menahan menit-menit terakhirnya dan menyimpannya ketika mengambil alih, dan
  `qc_minute` menyimpan satu baris per aliran dan menit. Karena itu QC diperbesar dengan lebih banyak CPU per pod, bukan
  dengan menambah replika.
- health: keduanya mengevaluasi sinyal yang sama dan menyajikan laporan yang sama. Hanya pemimpin yang mengirim ke
  webhook para pemilik.

**Menentukan ukuran qc.** Kedua replika mengerjakan seluruh pekerjaan, jadi beri ukuran yang sama, dan pilih ukuran node
yang mampu menampung satu replika. CPU bertambah menurut jumlah cuplikan per detik di seluruh jaringan (setiap rekaman
didekode), sedangkan memori menurut jumlah aliran (masing-masing menyimpan menit yang masih terbuka, baseline, dan
flag-nya). Ukur saat uji coba: amati CPU dan working set kontainer `qc` pada jam sibuk, atur permintaan CPU ke puncak
itu ditambah setengahnya, dan batas memori ke dua kali working set. Naikkan keduanya di overlay seiring penambahan
stasiun, dan periksa bahwa menit terbaru di `/v1/qc/streams` tetap dalam beberapa menit dari waktu nyata (tenggangnya 2
menit secara bawaan; nilai ini bagian dari penyetelan QC, sebuah dokumen pengaturan). Pod yang tidak lagi muat di satu
node adalah batas rancangan ini.

Lease dibuat oleh pod, tidak disimpan di Git: ArgoCD akan membatalkan setiap pembaruannya.
`kubectl get lease -n kaldera-platform` menunjukkan siapa yang memimpin.

Akun layanan setiap beban kerja hanya boleh membaca dan memperbarui Lease miliknya sendiri, tetapi `create` tidak dapat
dibatasi menurut nama di RBAC, sehingga akun itu dapat membuat Lease apa pun di namespace tersebut. Hal ini dapat
diterima: izinnya berupa Role di `kaldera-platform`, tidak berlaku di seluruh kluster; Lease tidak menyimpan data; dan
Lease yang sudah ada, yang dimiliki setiap beban kerja dengan pemilihan pemimpin sejak pertama kali mulai, tidak dapat
diubah atau dihapus oleh akun beban kerja lain. Satu-satunya penyalahgunaan yang tersisa, yaitu pod yang membuat Lease
milik beban kerja lain sebelum beban kerja itu pernah berjalan, memerlukan pod di dalam namespace yang sudah disusupi,
dan langsung terlihat di `kubectl get lease` sebagai pemegang yang bukan salah satu pod beban kerja itu. Menghapus Lease
tersebut membereskannya.

Dua beban kerja tetap benar-benar tunggal. **live-relay** (MediaMTX) mengikat setiap sesi WebRTC ke pod yang menjawabnya
dan menerbitkan media di satu alamat LoadBalancer. Pod kedua akan merusak sesi, sehingga pod dibuat ulang saat pembaruan
dan sebuah rilis memutus penonton yang sedang terhubung selama beberapa detik. **Hub notebook** (JupyterHub) menyimpan
keadaannya di volume ReadWriteOnce, dan JupyterHub hanya menjalankan satu hub. Keduanya tidak berada di jalur
peringatan. Keduanya tidak memiliki PodDisruptionBudget, karena budget pada satu replika akan memblokir setiap drain
node.

### Mode krisis

Menjelang lonjakan yang diperkirakan, seperti kenaikan tingkat aktivitas atau gempa yang dirasakan, aktifkan satu baris
yang dijadikan komentar di overlay yang disinkronkan aplikasi platform (`deploy/k8s/overlays/office/kustomization.yaml`,
atau overlay nasional) dengan menghapus tanda komentarnya:

```yaml
components:
  - ../../../releases/v1.4.0
  - ../../components/crisis
```

Lakukan commit dan push ke server Git internal. Komponen itu (`deploy/k8s/components/crisis`) menaikkan nilai minimum
autoscaler:

- masing-masing 4 replika: console, ingest, events, fdsnws, dataapi;
- masing-masing 3 replika: iam, openfga, broadcast;
- 3 replika: batas bawah projector yang digerakkan oleh lag;
- 3 replika: SeedLink.

Autoscaler tetap menambah replika di atas nilai minimum ini. ArgoCD mengambil commit itu pada pemeriksaan repositori
berikutnya, secara bawaan setiap tiga menit (`timeout.reconciliation`), atau seketika dengan **Refresh** dan **Sync**
pada aplikasi platform atau `argocd app sync platform`. Pod baru siap dalam satu atau dua menit setelah itu. Untuk
mengakhiri mode krisis, jadikan baris itu komentar lagi dan lakukan push; HPA kemudian mengurangi satu pod per menit
setelah lima menit yang tenang.

### Hal yang masih terbuka

- Nilai maksimum cocok untuk tiga node kantor. Sebuah overlay menaikkan `maxReplicas` pada kluster yang lebih besar, dan
  di OpenStack cluster autoscaler menambah node ketika pod tetap berstatus pending.
