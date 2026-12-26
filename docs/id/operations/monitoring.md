<!-- Translated from ../../operations/monitoring.md version 505b15a7c6d5 -->

# Pemantauan, log, dan kesehatan

Platform memantau dirinya sendiri dengan layanan kesehatannya sendiri. Platform tidak menjalankan Prometheus. Setiap
layanan menjawab endpoint probe yang sama. Layanan kesehatan membacanya bersama watermark, Kafka, dan penyimpanan, lalu
mengubah temuannya menjadi insiden. Insiden yang terbuka sampai ke tim piket melalui papan alarm.
Semua ini tidak dapat melaporkan bahwa platform mati seluruhnya; [watchdog di luar platform](watchdog.md) yang
melakukannya.

Konsol menampilkan hasilnya: Kesehatan aliran (insiden dan riwayat), Aliran peristiwa (Kafka), Penyimpanan (penyimpanan
dan pertumbuhannya), dan Papan situasi. Semuanya membaca layanan kesehatan di `/api/health/`. Untuk membacanya
diperlukan `health.platform.read`.

## Layanan kesehatan

`platform/cmd/health` menjalankan dua replika di `kaldera-platform`. Setiap `POLL_INTERVAL` (bawaan 15 s), layanan ini
mengambil satu potret sinyal platform dan menerapkan aturan di `platform/internal/health`. API-nya ada di
`contracts/openapi/health.yaml`.

**Gangguan menurut lapisan.** Setiap insiden memiliki satu akar masalah di satu lapisan, dari bawah ke atas:
infrastruktur lapangan, konektivitas, akuisisi, aliran, layanan data, aplikasi. Sumber daya yang gagal hanya karena
sesuatu di bawahnya gagal dicantumkan sebagai terdampak, bukan sebagai insiden tersendiri. Untuk setiap aliran, layanan
membandingkan watermark di gateway, ingest, dan arsip. Titik pertama yang datanya basi menunjukkan letak gangguan:
pengarsip, ingest, uplink gateway, Scream!, gateway, atau stasiun beserta pos atau tautan yang dilaluinya. Sebuah
aplikasi dianggap bermasalah ketika keluarannya basi sedangkan masukannya baru. Flag QC (garis datar, clipping, GPS
tidak terkunci, dan lainnya) dilekatkan pada aliran yang datanya masih tiba.

**Insiden.** Setiap replika mencatat waktu pembukaan dan penyelesaian. Insiden yang sudah selesai membentuk riwayat 500
insiden terakhir yang disimpan di memori, sehingga mulai ulang menghapusnya. Saat insiden dibuka dan selesai, pemimpin
mengirim notifikasi JSON ke webhook tim yang memiliki lapisan itu. Pemilik, batas data basi, dan batas lag adalah
dokumen pengaturan berjenis `health.rules`; lihat [Pengaturan di basis data](../architecture/settings.md). Aliran canary
setiap gateway adalah bagian dari gateway itu di registri, yang dibaca layanan kesehatan bersama jaringannya.

**Aliran peristiwa.** Jika `KAFKA_BROKERS` diisi, layanan mengambil sampel Kafka setiap `STREAMS_INTERVAL` (bawaan 15
s): laju tulis per topik, dan lag per grup consumer dalam jumlah pesan dan dalam detik pada laju tulis topik. Grup yang
tertinggal melampaui batasnya, atau melampaui setengah masa simpan topik, adalah insiden di lapisan aliran. Begitu juga
pesan yang dihapus karena masa simpannya habis sebelum dibaca grup. Kafka yang mati dilaporkan, tetapi tidak membuat
layanan ini dianggap tidak siap. Layanan hanya memakai permintaan metadata, offset, dan konfigurasi, sehingga tidak
pernah mengonsumsi pesan, dan menyimpan sampel 30 menit di memori untuk laju dan sparkline (`GET /v1/streams`). Aplikasi
Aliran peristiwa menandai consumer sebagai terlambat jika tertinggal lebih dari 60 s, macet jika terhubung dan ada pesan
menunggu tetapi tidak melakukan commit apa pun selama satu menit, dan berhenti jika tidak ada anggota yang terhubung.
Partisi yang belum pernah di-commit oleh sebuah grup dihitung terpisah dari lag. Ukuran dinyatakan dalam jumlah pesan,
bukan byte, dan SeedLink tidak memiliki lag karena membaca partisi tanpa grup consumer.

**Penyimpanan.** Setiap `STORAGE_INTERVAL` (bawaan 5 m), layanan mengukur ukuran, pertumbuhan, dan kapasitas setiap
penyimpanan: tabel ClickHouse, basis data PostgreSQL (melalui peran `pg_monitor`), arsip gelombang, dan berkas registri.
Setiap penyimpanan bersifat opsional. Pertumbuhan dihitung dari banyaknya data yang dipegang setiap penyimpanan per hari
data (hari arsip, partisi harian ClickHouse, indeks segmen menurut hari mulai, berkas registri menurut hari unggah),
dirata-ratakan atas paling banyak tujuh hari penuh terakhir, sehingga mulai ulang tidak menghilangkan apa pun; pengisian
susulan data lama tampak pada hari-hari lama itu, dan partisi bulanan ClickHouse dibagi rata ke hari-harinya sebagai
perkiraan yang diberi label. Jumlah hari sampai penuh adalah ruang kosong dibagi pertumbuhan jika disknya diketahui
(`system.disks` ClickHouse, sistem berkas arsip SDS); PostgreSQL hanya menampilkan ukuran. Arsip mengukur dirinya
sendiri (`GET /v1/usage` pada wavearchive, disimpan di cache 10 menit). Layanan kesehatan membaca dengan hak akses
minimum: pengguna ClickHouse `health` yang baca-saja dan terbatas pada tabel sistem dan `segment_index`, peran
PostgreSQL `health` di `pg_monitor` yang tidak dapat membaca tabel apa pun, dan KafkaUser `health` yang hanya memiliki
hak describe.

**Perbedaan versi.** Layanan ini membaca `/version` dari setiap layanan di `HEALTH_VERSION_SERVICES`. Layanan yang
berada pada rilis platform berbeda selama lebih dari `HEALTH_SKEW_GRACE` (bawaan 15 m) memunculkan satu insiden.
Acuannya adalah rilis yang dijalankan sebagian besar layanan. Pemutakhiran bertahap di dalam masa tenggang itu tidak
memunculkan apa pun.

**Cadangan.** Jika sebuah situs mengaktifkan komponen cadangan, job cadangan yang gagal atau terlambat menjadi insiden; lihat
[Pencadangan](backups.md).

**Jejak audit.** Entri yang diubah langsung di basis data IAM menjadi insiden (`HEALTH_IAM_URL`); lihat
[Segel](../architecture/auth.md#segel).

Halaman versi di konsol mencantumkan setiap layanan yang dibaca layanan kesehatan, dan setiap layanan tenant yang
dideklarasikan registri aplikasi (`service.yaml`-nya). Demo lokal menulis alamat setiap layanan yang dijalankannya ke
berkas yang disebut oleh `HEALTH_VERSION_SERVICES_FILE`, yang dibaca ulang oleh layanan kesehatan.

Worker tanpa Service Kubernetes (rsam, spectral, magnitude, classifier, detector, mlpicker) tidak dapat dibaca, sehingga
worker itulah yang melapor. Jika `KALDERA_HEALTH_URL` diisi, `serve_health` di SDK Python memulai heartbeat: setiap 30
s, worker mengirim rilis, commit, dan hash masukan pembangunan yang sama dengan `/version`, beserta nama pod dan waktu
mulai, ke `POST /v1/health/heartbeats` (izin `health.heartbeats.report`; layanannya adalah `service:<name>` milik
token). Layanan kesehatan menyimpan heartbeat terbaru setiap instans di basis datanya, sehingga setiap replika
melihatnya, dan mencantumkan instans terbaru yang terdengar dalam 2 menit terakhir. Worker yang diam lebih lama dari itu
dicantumkan sebagai tidak menjawab, dengan build yang terakhir dilaporkannya. Heartbeat yang gagal hanya dicatat di log;
worker terus bekerja dan mencoba lagi 30 s kemudian. Layanan yang dideklarasikan tetapi alamatnya tidak dimiliki layanan
kesehatan dan belum pernah terdengar dicantumkan sebagai tidak diketahui, bukan dihilangkan dari daftar.

Siaran kamera langsung yang seharusnya selalu menyala tetapi tidak menampilkan gambar juga menjadi insiden, jika
`HEALTH_LIVE_URL` diisi.

## Probe dan endpoint status

Setiap layanan Go memakai `platform/internal/server`. Worker Python memakai `serve_health` di SDK Python, dan layanan
API Python menyajikan jalur yang sama sendiri. Semuanya menyajikan:

- `GET /healthz`: liveness. Selalu 200 selama proses berjalan. Endpoint ini tidak pernah memeriksa dependensi, sehingga
  gangguan basis data tidak memulai ulang semua replika sekaligus.
- `GET /readyz`: readiness. 200 hanya jika setiap pemeriksaan lulus (misalnya basis data dan OpenFGA) dan layanan tidak
  sedang dihentikan. Saat menerima SIGTERM, jawabannya lebih dahulu berubah menjadi 503, sehingga lalu lintas dialihkan.
- `GET /version`: rilis platform (`KALDERA_RELEASE`), commit, dan hash masukan pembangunan.

`/readyz` dan `/version` membawa header `Kaldera-Release` dan `Kaldera-Commit`. Kubernetes memakai `/healthz` untuk
probe liveness dan startup, serta `/readyz` untuk readiness. Layanan kesehatan memeriksa `/readyz` pada jalur data inti
(`HEALTH_SERVICES`: ingest, wavearchive, fdsnws, seedlink, qc, registry, device).

Beberapa layanan menambahkan statusnya sendiri: wavearchive menyajikan `/v1/watermarks` dan `/v1/usage`, federate
menyajikan `/v1/stats`, dan laporan aliran QC memuat penghitungnya. Beberapa worker latar belakang membuat `/readyz`
bergantung pada pekerjaan terakhir; RSAM, misalnya, hanya siap jika ada perhitungan yang berhasil dalam 3 menit terakhir
ditambah lag-nya.

Layanan platform tidak menyediakan endpoint `/metrics` Prometheus. Pod monitor CloudNativePG dinyalakan, tetapi
repositori ini tidak memasang Prometheus untuk membacanya. `metrics-server` menyediakan metrik sumber daya hanya untuk
autoscaling.

## Pemilihan pemimpin

Layanan dengan lebih dari satu replika memilih pemimpin dengan Lease Kubernetes (`platform/internal/lease`, dan
`kaldera.lease` di Python). Setiap replika melakukan pekerjaan yang sama; hanya pemimpin yang menjalankan efek samping
yang harus terjadi satu kali. Nama Lease adalah `LEADER_LEASE`, misalnya `health`, `qc`, `rsam`, `detector`, atau
`similarity`.

Tidak ada endpoint status umum untuk ini. Lihat objek Lease dengan `kubectl -n kaldera-platform get lease`, atau cari
baris log `leader election` yang ditulis setiap replika ketika menjadi pemimpin atau berhenti memimpin. Laporan aliran
QC dan status worker similarity memuat kolom `leader`.

## Kesehatan di papan alarm

Layanan alarm membaca `GET /v1/health` setiap `ALARMS_POLL_EVERY` (bawaan 30 s; `ALARMS_HEALTH_URL` mengarahkannya ke
layanan kesehatan). Setiap insiden yang terbuka menjadi satu alarm, dengan kunci `health:<incident key>` dan akar
masalah sebagai subjeknya. Alarm itu hilang ketika insidennya selesai.

Tingkat keparahan mengikuti akar masalah: layanan, gateway, server akuisisi, atau apa pun di lapisan layanan data
bernilai tinggi; satu aliran bernilai rendah; selain itu, termasuk cadangan yang gagal, sedang. Aturan penerusan
bawaan "Platform health" mengirim alarm kesehatan dengan tingkat sedang ke atas kepada tim platform dengan notifikasi
menyala. Ubah aturan itu di aplikasi Alarm & piket; lihat [Alarm](../duty/alarms.md).

## Log

Alloy berjalan di setiap node dan mengirim keluaran setiap pod ke Loki, keduanya di namespace `kaldera-logs`, dengan
label `service`, `namespace`, dan `level`. Loki menyimpan 30 hari di penyimpanan objek, di bucket `kaldera-logs`, yang
dimiliki oleh pengguna objek `loki`. Buat bucket itu dengan cara yang sama seperti bucket lainnya. Hanya layanan `logs`
yang melakukan kueri ke Loki; aplikasi Log di konsol membacanya melalui layanan itu di `/api/logs/`, yang memerlukan
`logs.lines.read` (relasi `log_reader`, yang sengaja harus diberikan secara khusus). Layanan log menjawab volume dari
waktu ke waktu, layanan dan stasiun yang memiliki baris log, dan baris log itu sendiri (`contracts/openapi/logs.yaml`).
Stasiun mengirim baris log-nya sendiri; lihat [agen stasiun](../edge/agent.md).
