<!-- Translated from ../../architecture/fault-isolation.md version 68c5970e0c6d -->

# Lapisan, kontrak, dan isolasi gangguan

## Pertanyaan yang dijawab dokumen ini

Ketika data berhenti, atau sebuah aplikasi menampilkan sesuatu yang salah, pertanyaan pertamanya adalah: **lapisan mana
yang bermasalah?** Apakah stasiun gunung api (daya, sensor), tautan radio, perangkat lunak akuisisi, metadata aliran,
layanan data platform, atau aplikasinya? Cloud menjawab pertanyaan ini dengan pelapisan yang ketat. Setiap lapisan
memiliki kontrak, sinyal kesehatan, dan pemilik, dan sebuah gangguan dikaitkan dengan lapisan terendah yang tidak sehat.
Dokumen ini menerapkan disiplin yang sama pada platform pemantauan.

## Lapisan-lapisannya

```
 ┌───────────────────────────────────────────────────────────────────────────────────────────────┐
 │ 6  APPLICATIONS (SaaS)  RSAM and tremor dashboards, event detection, assessments, notices,      │
 │                         public portal, research apps. Consume products and streams only.        │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 5  DATA SERVICES        ingest, event bus, archive, realtime distribution (SeedLink), query       │
 │                         (FDSNWS, API). Store, move and serve streams. Do not know about hardware. │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 4  STREAMS              the logical, named measurements (FDSN SID), their metadata and epochs,    │
 │                         and their quality: complete, on time, correctly timed, correctly described │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 3  ACQUISITION          getting data off devices into the platform: drivers, Scream!, gateways,   │
 │                         edge buffers. The ONLY layer that knows vendor formats (GCF, Scream).     │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 2  CONNECTIVITY         links and paths: radio, cellular, VSAT, fibre, repeaters, observatory LAN,│
 │                         WAN between regions. Moves bytes. Does not know what the bytes are.       │
 ├───────────────────────────────────────────────────────────────────────────────────────────────┤
 │ 1  FIELD INFRASTRUCTURE sites, enclosures, power (solar, battery), sensors, digitizers, GNSS      │
 │                         clocks, edge computers. Physical things that exist and wear out.         │
 └───────────────────────────────────────────────────────────────────────────────────────────────┘
   Cross-cutting, below or beside everything: SUBSTRATE (Kubernetes, storage, servers, office power) and
   FOUNDATION (identity, authorization, audit, resource registry). Both have their own health and owners.
```

Dua aturan membuat pelapisan ini bersih:

1. **Sebuah lapisan hanya bergantung pada kontrak lapisan yang tepat di bawahnya.** Aplikasi tidak pernah membaca
   Scream! atau berkomunikasi dengan gateway. Aplikasi membaca aliran dan produk. Layanan data tidak pernah mengurai
   GCF. Akuisisi tidak pernah memutuskan tingkat aktivitas.
2. **Format vendor tidak pernah naik keluar dari lapisan 3.** Blok GCF masuk ke gateway, dan yang keluar adalah rekaman
   miniSEED 3 dengan SID FDSN. Mengganti satu merek digitizer dengan merek lain hanya mengubah lapisan 3.

## Lapisan adalah peran, bukan jenis perangkat lunak

Lapisan sebuah komponen ditentukan oleh **perannya di jalur data**, bukan oleh apakah komponen itu perangkat lunak atau
perangkat keras. Scream! adalah program yang berjalan di sebuah PC, tetapi bukan aplikasi di lapisan 6:

- **Aplikasi memakai platform.** Aplikasi membaca aliran dan produk, lalu menghasilkan keputusan. Platform tidak
  bergantung pada apa pun di lapisan 6.
- **Scream! memasok platform.** Scream! adalah konsentrator data dari vendor. Scream! menerima GCF dari digitizer dan
  menyajikannya kepada siapa pun yang terhubung. Letaknya di hulu setiap aliran, sehingga jika Scream! berhenti, setiap
  aliran yang dibawanya ikut berhenti. Itulah perilaku komponen akuisisi.

Logika yang sama menempatkan perangkat lunak lain. Firmware digitizer adalah lapisan 1, bagian dari peralatan. Perangkat
lunak perutean modem radio adalah lapisan 2. Gateway kita adalah lapisan 3. Cloud bekerja dengan cara yang sama:
hypervisor adalah perangkat lunak, tetapi termasuk lapisan infrastruktur.

Scream! dimodelkan dengan dua sumber daya, sehingga dua jenis kegagalannya tetap terpisah:

| Sumber daya | Lapisan | Gagal ketika |
|---|---|---|
| `acquisitionServers/scream-obs1` (jenis `scream`, alamat, versi, digitizer mana yang diterimanya) | 3 Akuisisi | Scream! tidak berjalan, menolak koneksi, atau kehilangan blok |
| `equipment/pc-acq-01` (PC tempatnya berjalan, terpasang di sebuah ruangan di observatorium) | 1 Infrastruktur lapangan | PC kehilangan daya, disknya penuh, atau rusak |

Scream! juga memiliki GUI yang dipakai staf untuk melihat gelombang. Pemakaian itu berada di luar platform. GUI bukan
bagian dari jalur data dan tidak mengubah lapisan Scream!.

Jika kelak digitizer mengirim data secara langsung (misalnya melalui SeedLink dari digitizer yang lebih baru), Scream!
dihapus dari lapisan 3 dan tidak ada yang berubah di atasnya. Itulah ujian bagi batas lapisan yang bersih.

## Apa yang disediakan, diukur, dan dimiliki setiap lapisan

| Lapisan | Yang disediakan ke atas (kontraknya) | Sinyal kesehatan yang diukur | Cara platform mengelolanya | Pemilik |
|---|---|---|---|---|
| 1 Infrastruktur lapangan | Peralatan yang bertenaga, terpasang, dan berfungsi di posisi yang diketahui, beserta respons instrumen dan jamnya | Tegangan baterai, arus pengisian, suhu kotak peralatan, posisi massa sensor, keadaan digitizer, penguncian GNSS (dari aliran state-of-health dan blok status GCF) | **Mencatat** (inventaris, instalasi, kalibrasi), **mengamati** (SOH), **bertindak** jika perangkat kerasnya memungkinkan (mematikan dan menyalakan daya dari jauh, konfigurasi melalui driver), dan **perintah kerja** untuk orang | Teknik lapangan |
| 2 Konektivitas | Jalur yang mengantarkan byte dari stasiun ke wilayah, dan antarwilayah | Tautan hidup atau mati, RSSI dan SNR, kehilangan paket, latensi, throughput, keterjangkauan per hop | **Topologi** (sumber daya Link dan Route), **probe** aktif, telemetri tautan dari radio dan modem, serta anggaran kapasitas (Placement) | Tim jaringan |
| 3 Akuisisi | Setiap cuplikan yang dihasilkan perangkat, didekode dengan benar dan diubah menjadi rekaman aliran, disangga sampai platform menerimanya | Koneksi Scream!, celah nomor urut, jumlah pemulihan, galat dekode, aliran yang tidak terpetakan, tumpukan di penyangga, galat unggahan | Armada: konfigurasi yang diinginkan, rilis, peluncuran, mulai ulang | Tim edge platform |
| 4 Aliran | Aliran bernama yang lengkap, tepat waktu, dengan pewaktuan dan deskripsi yang benar | Kelengkapan, latensi, celah data, mutu pewaktuan, kecocokan metadata (laju, kode), QC sinyal (datar, terpotong, tingkat derau) | Registri aliran (spec yang dideklarasikan, status yang diamati), epoch metadata, aturan QC | Operasi data (operator jaringan) |
| 5 Layanan data | Penyimpanan yang tahan lama, penyebaran realtime, dan kueri dengan ketersediaan yang dinyatakan | Tingkat galat ingest, ketertinggalan event bus, latensi penulisan arsip, klien SeedLink, latensi dan galat kueri | Operator Kubernetes, SLO, GitOps | Tim platform |
| 6 Aplikasi | Produk dan keputusan: RSAM, peristiwa, penilaian, pemberitahuan | Galat aplikasi, kebaruan produk, ketertinggalan pemrosesan, pemeriksaan keluaran yang salah terhadap data yang diketahui | Runtime aplikasi, manifes, katalog (bagian "Membangun SaaS di atasnya") | Pemilik aplikasi, analis observatorium |

"Mengelola" memiliki arti yang berbeda di setiap lapisan. Cloud selalu dapat bertindak pada perangkat kerasnya. Platform
ini dapat bertindak sepenuhnya pada lapisan 3 sampai 6, dan hanya sebagian pada lapisan 1 dan 2. Di kedua lapisan itu
platform mencatat apa yang ada, mengamati kesehatannya, bertindak melalui driver jika perangkat kerasnya memungkinkan,
dan selain itu membuat perintah kerja untuk seseorang. Batas itu disengaja. Model tidak boleh berpura-pura dapat
merekonsiliasi baterai yang rusak.

## Cara menemukan letak gangguan

### 1. Setiap sumber daya melaporkan status beserta penyebabnya

Setiap sumber daya di registri memiliki kondisi status ([platform-model.md](platform-model.md)). Kondisi yang bernilai
salah karena sesuatu di bawahnya **menyebutkan penyebabnya**, bukan melaporkan kegagalannya sendiri:

```yaml
kind: Stream            # lapisan 4
metadata: { name: .../networks/xx/stations/stn01/streams/00-hhz }
status:
  conditions:
    - type: Flowing
      status: "False"
      reason: UpstreamUnavailable
      cause: //telemetry-net.openkaldera.org/projects/observatory-ops/locations/id-obs1/links/rpt-delta-stn01
      layer: connectivity
      since: 2026-11-27T04:10:00Z
```

Graf ketergantungan berasal dari model sumber daya itu sendiri, bukan dari diagram yang digambar manual:

```
Application ─reads→ Stream ─acquiredBy→ Gateway / Agent ─connectsTo→ Scream! server
                      │                                         │
                      └─producedBy→ Equipment ─installedAt→ Platform ─reachedBy→ Route → Link → Link
```

Layanan diagnosis menelusuri graf ini dari gejala ke bawah dan melaporkan **sumber daya terendah yang tidak sehat**
sebagai akar masalah. Itulah jawaban untuk "temukan lapisan yang mana", dihitung alih-alih ditebak. Segala sesuatu di
atas akar masalah ditandai sebagai sumber daya yang *terdampak*, bukan sebagai kegagalan tersendiri. Dengan demikian
satu repeater yang mati tampil sebagai satu insiden konektivitas dengan dua belas stasiun terdampak, bukan sebagai dua
belas alarm stasiun.

### 2. Penghitungan per hop di jalur data

Kondisi status menyebutkan apa yang mati. Penghitungan per hop menyebutkan **di mana data hilang**. Setiap hop di jalur
data menerbitkan, untuk setiap aliran, watermark-nya (waktu akhir cuplikan terbaru yang dimilikinya) dan jumlah cuplikan
per menit:

```
 digitizer ─radio─▶ Scream! ──▶ gateway (received) ──▶ gateway (buffered) ──▶ ingest ──▶ event bus ──▶ archive ──▶ app
                     hop A        hop B                  hop C                  hop D      hop E          hop F       hop G
```

Membandingkan hop yang bersebelahan menunjukkan letak kehilangan atau keterlambatan dengan tepat:

| Yang ditunjukkan hop | Letak gangguan | Lapisan |
|---|---|---|
| Nomor urut Scream! berkesinambungan, tetapi cuplikan sebuah aliran memiliki celah waktu, sudah sejak di gateway | Sebelum Scream!: stasiun atau tautannya | 1 atau 2. Lihat aturan radius dampak di bawah. |
| Celah pada nomor urut Scream! di gateway, dipulihkan dengan pengiriman ulang | Antara Scream! dan gateway; pulih sendiri | 3. Dihitung, tidak menimbulkan alarm, kecuali jika tidak dapat dipulihkan. |
| Diterima gateway tetapi tidak disangga | Galat dekode, aliran tidak terpetakan, atau disk | 3 |
| Disangga, tetapi tumpukannya bertambah dan ingest belum menerimanya | Jalur gateway ke platform, atau ingest | 2 (LAN kantor atau WAN) atau 5. Kode galat unggahan menunjukkan yang mana. |
| Diterima ingest, tidak ada di arsip atau terlambat di realtime | Event bus atau pengarsip | 5 |
| Ada dan tepat waktu di arsip, tetapi aplikasinya basi atau salah | Aplikasinya | 6 |

### 3. Radius dampak memisahkan stasiun dari tautan dari platform

Ketika sebuah aliran berhenti, lihat aliran lain mana yang berhenti pada saat yang sama:

| Yang berhenti bersamaan | Penyebab yang paling mungkin | Lapisan |
|---|---|---|
| Satu kanal sebuah stasiun, kanal lainnya baik | Sensor, kanal digitizer, atau perubahan pemetaan | 1 (atau 4 jika metadatanya berubah) |
| Semua kanal satu stasiun, SOH menunjukkan baterai menurun sebelum berhenti | Daya | 1 |
| Semua kanal satu stasiun, SOH terakhir normal, RSSI tautan menurun | Tautannya | 2 |
| Semua stasiun di belakang satu repeater | Repeater atau tautannya | 2 (atau 1 untuk daya repeater) |
| Setiap stasiun dari satu server Scream! | Scream!, gateway, atau LAN observatorium | 3 |
| Setiap stasiun di wilayah itu, sementara aliran canary (di bawah) juga berhenti | Platform | 5 atau substrat |
| Data baik di mana-mana, tetapi satu aplikasi salah | Aplikasi tersebut | 6 |

Sumber daya Route (lapisan 2) dan Installation (lapisan 1) memberikan pengelompokan "di belakang satu repeater" dan
"sistem daya yang sama" secara otomatis.

**Probe tautan menyebutkan hop yang gagal.** Sebuah Link di registri dapat memiliki `probe`: target TCP di seberang
tautan (biasanya port manajemen radio di ujung jauh) dan agen SNMP v2c opsional untuk tingkat sinyal (RSSI, SNR). Alamat
probe hanya ditampilkan kepada pemanggil yang boleh membaca lokasi presisi. Gateway berada di kantor tempat setiap rute
berakhir, sehingga gateway-lah yang melakukan probe (`edge/internal/linkprobe`): setiap 10 s dengan batas waktu 3 s,
dengan menyimpan 30 hasil terakhir; tautan dianggap hidup jika salah satu dari 3 hasil terakhir berhasil, dan kehilangan
dihitung atas 30 hasil itu. Community SNMP berasal dari `GATEWAY_SNMP_COMMUNITY` di host gateway, tidak pernah dari
registri. Hasilnya dikirim dalam laporan status setiap gateway (`links`). Layanan health menganggap sebuah tautan mati
hanya jika setiap gateway yang melakukan probe padanya gagal. Untuk stasiun yang tidak mengirim data, tautan gagal
dengan stasiun terbanyak di belakangnya adalah akar masalah, tautan di seberangnya dan stasiun di belakang tautan-tautan
itu terdampak (akar masalahnya `link/<id>`), dan ini didahulukan daripada insiden pos. Probe yang gagal sementara setiap
stasiun di belakang tautan itu tetap mengirim data menjadi insiden tersendiri tanpa dampak: jalur cadangan membawa
datanya, atau target probe-nya salah. Probe hanya memakai TCP; radio tanpa layanan TCP memerlukan perangkat kecil di
belakangnya sebagai target.

**Peta jaringan menunjukkan apakah data mengalir.** Di Jaringan & lokasi, sebuah tautan bergerak hanya selama data dari
stasiun di baliknya tiba: stasiun melapor, atau salah satu alirannya mencapai gateway dalam 30 detik terakhir. Probe
yang menjawab saja tidak cukup. Hijau bergerak berarti normal; kuning tua yang bergerak berarti kehilangan 5% atau
lebih, atau probe gagal tetapi data tetap tiba; kuning tua bertitik dengan tanda jeda berarti tidak ada data yang tiba;
merah dengan tanda silang berarti probe gagal. Tautan tanpa informasi terkini tetap abu-abu. Daftar **Aliran data** di
samping peta menyebut stasiun yang terdampak dan apa yang perlu diperiksa, dan mencantumkan penyebab bersama satu kali.

### 4. Aliran canary memisahkan gangguan lapangan dari gangguan platform

Setiap gateway menghasilkan **aliran canary** sintetis (misalnya `FDSN:XX_GWA01__L_O_G`) dengan laju rendah. Aliran ini
masuk di gateway dan melewati setiap hop platform sampai ke arsip dan server realtime. Datanya sudah diketahui
sebelumnya, sehingga dapat diperiksa dengan tepat.

- Jika canary sehat sedangkan aliran sebuah stasiun tidak, gangguannya ada di lapisan 1 sampai 3 di sisi lapangan.
- Jika canary juga gagal, gangguannya ada di platform, di antara gateway dan consumer.

Aplikasi diperlakukan sama: setiap aplikasi memiliki masukan sintetis dengan keluaran yang diketahui, yang diperiksa
terus-menerus.

### 5. Gangguan mutu bukan gangguan pengiriman

Sebuah aliran dapat tiba lengkap dan tepat waktu tetapi tetap salah: datar, terpotong, berderau, atau diberi waktu oleh
jam yang tidak terkunci. Lapisan aliran menjalankan pemeriksaan mutu (tingkat derau terhadap baseline stasiun, detektor
sinyal datar dan terpotong, penguncian GNSS dari blok status) dan mengaitkan hasilnya dengan **peralatan** (lapisan 1),
bukan dengan pengiriman. Gangguan sensor adalah masalah lapangan meskipun datanya tiba dengan sempurna.

Dalam build saat ini, layanan health membaca penanda dari layanan qc ([noise-qc.md](../seismology/noise-qc.md)). Gangguan
QC pada aliran yang datanya tetap tiba menjadi insiden lapisan lapangan: pada stasiun untuk penguncian GPS, pada kanal
untuk sinyal datar, mati, atau terus-menerus terpotong. Baterai yang sangat lemah pada stasiun yang masih mengirim data
menjadi insiden stasiun ("akan berhenti ketika baterainya habis"); pada stasiun yang sudah tidak mengirim data, hal itu
ditambahkan ke bukti insiden tersebut. Aliran yang berhenti mempertahankan akar masalahnya yang sudah ada. Peringatan
dan informasi masuk ke daftar `quality` aliran untuk konsol, tidak ke insiden.

## Membangun SaaS di atasnya

Aplikasi adalah tenant platform, persis seperti produk SaaS adalah tenant cloud publik.

- **Aplikasi hanya memakai kontrak**: aliran (realtime dan arsip), produk (dataset), peristiwa, dan registri sumber
  daya, semuanya melalui API dan SDK (Python, Go, R, TypeScript). Tidak ada jalur dari aplikasi ke gateway, ke Scream!,
  atau ke bagian dalam event bus.
- **Aplikasi mendeklarasikan ketergantungannya** dalam sebuah manifes. Masukan yang dideklarasikan menjadikan aplikasi
  bagian dari graf ketergantungan, sehingga ketika sebuah aliran masukan berhenti, aplikasi menampilkan "terdampak oleh"
  aliran itu, bukan gagal dengan sendirinya:

  ```yaml
  apiVersion: services.openkaldera.org/v1
  kind: Application
  metadata: { name: projects/observatory-ops/locations/id-obs1/applications/rsam }
  spec:
    image: registry.local/apps/rsam:1.0.0
    inputs:
      streams: { selector: { volcano: "999999", channel: "HHZ" } }   # setiap broadband vertikal di Volcano 1
    outputs:
      streams: [ { derivedFrom: input, suffix: rsam-1m } ]
    freshness: 2m                                                        # SLO miliknya sendiri
  ```

- **Platform yang menjalankannya**: komputasi, identitas, akses data yang dibatasi, penyimpanan, log dan metrik, serta
  penskalaan. Aplikasi dipasang oleh operator ResearchService (lihat Compute di [platform-model.md](platform-model.md)).
- **Aplikasi bersifat multi-tenant menurut proyek**: aplikasi RSAM yang sama melayani satu observatorium untuk Volcano 1
  dan pusat nasional untuk setiap gunung api, dengan akses yang ditentukan oleh binding peran ([auth.md](auth.md)).

Contoh aplikasi pertama: RSAM dan SSAM, dasbor tremor dan laju peristiwa, deteksi peristiwa dan pemilihan fase otomatis,
alur kerja penilaian aktivitas, penerbitan pemberitahuan VONA dan CAP, serta portal status publik.

## Bagaimana ini menjaga pengembangan tetap bersih

| Lapisan | Kode (tata letak yang dituju) | Diuji terhadap | Tiruan yang dipakai dalam pengujian |
|---|---|---|---|
| 1 Infrastruktur lapangan | `platform/field`, `platform/inventory` | Instalasi yang tercatat, inventaris SeisComP yang diimpor | — |
| 2 Konektivitas | `platform/telemetry-net`, probe di `edge/` | Contoh telemetri tautan | Tautan simulasi dengan kehilangan dan penundaan |
| 3 Akuisisi | `edge/internal/scream`, `edge/internal/gateway`, `shared/gcf` | Vektor GCF dari ObsPy, tangkapan Scream! yang nyata | `screamsim` (server Scream! dengan gangguan yang disuntikkan) |
| 4 Aliran | `platform/streams`, `shared/mseed3` | Vektor libmseed, validasi StationXML | Aliran rekaman |
| 5 Layanan data | `platform/cmd/ingest`, `platform/cmd/wavearchive`, realtime | Rangkaian e2e dengan latihan kegagalan | Gateway simulasi |
| 6 Aplikasi | `services/<app>` | Masukan yang diketahui dengan keluaran yang diharapkan | Aliran rekaman melalui SDK |

Kontrak setiap lapisan berada di `contracts/`. Sebuah lapisan dikembangkan dan diuji terhadap tiruan lapisan di
bawahnya, sehingga perubahan di satu lapisan terbukti benar sebelum bertemu dengan lapisan lain. Pemilik dalam tabel
pertama juga menjadi sasaran piket: keluaran diagnosis menyebutkan sebuah lapisan, dan lapisan itu menyebutkan sebuah
tim.

## Apa yang diubah dokumen ini dalam build saat ini

- Gateway menerbitkan watermark dan jumlah per aliran (hop B dan C) di endpoint statusnya, dan kondisinya sendiri
  menyebutkan penyebabnya (Scream! tidak terjangkau, platform tidak terjangkau).
- Ingest dan pengarsip menerbitkan watermark per aliran yang sama (hop D sampai F), sehingga hop dapat dibandingkan.
- Gateway menghasilkan aliran canary.
- Layanan `health` di platform membangun graf ketergantungan dari registri, mengumpulkan kondisi dan watermark, serta
  menghitung akar masalah. Layanan ini dibangun setelah jalur gelombang, dan konsol menampilkan keluarannya per lapisan.
