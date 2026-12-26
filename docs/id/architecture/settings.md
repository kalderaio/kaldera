<!-- Translated from ../../architecture/settings.md version 23cdea52d782 -->

# Pengaturan di basis data

Pengaturan operasional tersimpan di basis data masing-masing layanan sebagai dokumen JSON berversi. Orang mengubahnya di
konsol. Setiap replika menerapkan perubahan tanpa perlu dijalankan ulang.

## Aturannya

Penyetelan per gunung api ditempatkan di dokumen pengaturan, bukan di variabel lingkungan atau di dalam kode. Gunung api
baru, pemicu STA/LTA yang berbeda, atau puncak yang bergeser cukup menjadi perubahan dokumen, yang dibuat oleh orang
dengan izin yang tepat dan dicatat beserta siapa, kapan, dan alasannya.

Variabel lingkungan dipakai untuk perangkaian instalasi: URL basis data, URL layanan lain, token, alamat yang didengarkan,
interval polling, dan path berkas isi awal. Nilainya sama untuk setiap gunung api yang dipantau suatu wilayah.

Kode hanya memuat nilai bawaan. Bidang yang tidak diisi dalam dokumen memperoleh nilai bawaannya saat dokumen divalidasi.

## Backend dokumen pengaturan

`platform/internal/settingsdoc` adalah paket Go yang dipakai bersama. Layanan Python mengikuti model yang sama dalam
`settings.py` masing-masing.

- **Cakupan (scope).** Satu dokumen per cakupan. Cakupan biasanya berupa id gunung api. Cakupan lainnya adalah unit
  observatorium, gateway lapangan, atau jaringan FDSN.
- **Jenis (kind).** Setiap kumpulan dokumen memiliki jenis, seperti `events.volcanoes` atau `qc.tuning`. Hasil ekspor
  memuat jenis itu, dan impor dengan jenis yang salah ditolak.
- **Penyimpanan.** Satu tabel per jenis di basis data layanan, dibuat oleh migrasi layanan tersebut. Setiap baris adalah
  satu versi dari satu cakupan: `scope`, `version`, `doc` (JSONB), `updated_by`, `updated_at`, `note`. Doc bernilai `NULL`
  berarti versi itu menghapus cakupannya. Baris tidak pernah diperbarui atau dihapus.
- **Versi.** Setiap penulisan menambah satu versi. Penulisan menyebutkan versi yang menjadi titik awalnya. Jika cakupan itu
  sudah berubah, penulisan gagal karena konflik (HTTP 409) dan pemanggil memuat ulang. Penulisan mengambil advisory lock
  per tabel, sehingga penulisan dari beberapa replika tidak pernah saling menyela. Pengembalian ke versi sebelumnya menulis
  ulang versi lama sebagai versi berikutnya.
- **Validasi.** Setiap jenis memiliki validator. Validator menolak bidang yang tidak dikenal, sehingga salah ketik menjadi
  kesalahan, bukan kunci yang diabaikan diam-diam. Validator mengisi nilai bawaan dan mengembalikan dokumen yang sudah
  dinormalkan; dokumen itulah yang disimpan. Kesalahan dikembalikan sebagai HTTP 400 dengan pesan untuk orang yang membuat
  perubahan.
- **Mengikuti perubahan.** Setiap replika memeriksa sebuah penanda (nomor baris tertinggi di tabel) setiap
  `SETTINGS_INTERVAL` (bawaan 5 s di layanan Go). Saat penanda itu berubah, replika memuat ulang dokumen yang berlaku. Jika
  pemuatan ulang gagal, replika tetap memakai dokumen yang dimilikinya.
- **Isi awal.** Saat pertama kali berjalan, ketika tabel belum memuat satu cakupan pun, layanan menulis sebuah berkas ekspor
  sebagai versi-versi pertama (misalnya `EVENTS_SEED`, `QC_SEED`, `HEALTH_SEED`, `THERMAL_SEED`; bawaannya ada di
  `deploy/local/config/`). Setelah itu basis data yang berlaku dan berkas tersebut diabaikan.
- **Audit.** Setiap perubahan menulis satu baris log terstruktur bertanda `audit=true`, dengan pelaku, cakupan, dan versinya,
  dan masuk ke jejak audit platform ([auth.md](auth.md#jejak-audit)).
- **Pengembangan.** Tanpa URL basis data, QC dan health menyimpan versi-versinya dalam berkas JSON di bawah `.state/`.

### Bentuk HTTP

Layanan memasang rute yang sama di bawah sebuah prefiks, biasanya `/v1/settings`:

| Rute | Fungsi |
|---|---|
| `GET /v1/settings` | dokumen yang berlaku untuk setiap cakupan |
| `GET /v1/settings/{scope}` | dokumen yang berlaku untuk satu cakupan |
| `GET /v1/settings/{scope}/history` | versi-versi suatu cakupan, dari yang terbaru |
| `PUT /v1/settings/{scope}` | menulis versi berikutnya; doc null menghapus cakupan |
| `POST /v1/settings/{scope}/rollback` | menulis ulang versi yang lebih lama |
| `GET /v1/settings/export` | semua dokumen yang berlaku sebagai satu berkas JSON |
| `POST /v1/settings/import` | menulis cakupan dalam berkas yang isinya berbeda; `dry_run=true` hanya melaporkan perbedaannya |

Impor menulis semua perubahannya dalam satu transaksi. Impor tidak pernah menghapus cakupan. Isi permintaan dan respons
ada di kontrak setiap layanan di `contracts/openapi/` dan ditampilkan oleh aplikasi Pengembang.

### Siapa yang boleh membaca dan menulis

Setiap layanan memeriksa dua izin dari `contracts/authz/permissions.yaml`: `<service>.settings.read` dan
`<service>.settings.update`. Membaca memerlukan relasi viewer pada platform. Menulis memerlukan reviewer untuk
pengaturan ilmiah (peristiwa, deformasi, infrasonik, termal) dan operator untuk pengaturan operasional (QC, health).

## Dokumen pengaturan gunung api

Layanan peristiwa menyimpan satu dokumen per gunung api (jenis `events.volcanoes`, tabel `events_volcano_settings`,
cakupan: id gunung api). Kodenya ada di `platform/internal/events/volcano_settings.go`, dengan `model.go` untuk tipe
`Volcano` dan `volcano_noise.go` untuk blok derau.

Bidang tingkat atas: `display_name`, `timezone`, `magnitude`, `location` (puncak, model kecepatan, volume pencarian),
`alerts` (aturan laju), `classification`, dan `stations`, yaitu stasiun seismik gunung api itu dalam bentuk `NET.STA`.
Selain itu, setiap aplikasi otomatis memiliki blok opsionalnya sendiri:

| Blok | Dipakai oleh | Nilai bawaan jika tidak diisi |
|---|---|---|
| `detector` | detektor jaringan STA/LTA | kanal HHZ, 3 stasiun, 1–15 Hz, STA 1 s, LTA 30 s, aktif 3,5, nonaktif 1,5 |
| `mlpicker` | pemilih fase PhaseNet | kanal `HH?`, 3 stasiun |
| `rsam` | RSAM | kanal masukan HHZ, jeda 120 s |
| `spectral` | SSAM, indeks frekuensi, DSAR | seperti RSAM, ditambah 16 pita 0,25–25 Hz, FI 1–2 / 10–20 Hz, DSAR 4,5–8 / 8–16 Hz |
| `similarity` | famili dan pencocokan templat | HHZ, 2–10 Hz, jendela P −0,5 sampai +4 s, CC 0,8, 2 stasiun, 30 hari |
| `asl` | lokasi sumber berdasarkan amplitudo dan perpindahan tereduksi | HHZ, 5–10 Hz, jendela 60 s, gelombang permukaan, Q 50, 1,5 km/s, 4 stasiun, grid 12 km dengan jarak 120 m di sekitar `location.summit` |
| `noise` | dv/v dari derau lingkungan di layanan prakiraan | HHZ, 0,5–2 Hz, coda 5–25 s, stack 5 hari, regangan 0,02, 30 hari |
| `waveforms` | alat bentuk gelombang | `mains_hz` untuk filter notch, 0 berarti tidak diatur |

Sebuah blok nonaktif kecuali `enabled` bernilai true. Validasi juga memeriksa blok terhadap gunung apinya: stasiun acuan
harus termasuk dalam `stations`, dan detektor yang aktif memerlukan sedikitnya `min_stations` stasiun.

Aplikasi membaca hasilnya dari `GET /v1/volcanoes` di layanan peristiwa. Aplikasi tidak membaca rute pengaturan. RSAM,
misalnya, membaca ulang setiap 30 sampai 60 s. Mengubah susunan jendela similarity akan memproses ulang
peristiwa-peristiwanya.

Layanan yang sama menyimpan rute peringatan sebagai jenis kedua, `events.routing`, di bawah `/v1/alert-routing/settings`.

## Kawasan rawan bencana

Peta kawasan rawan bencana sebuah gunung api adalah dokumen tersendiri (jenis `events.hazard-zones`, tabel
`events_hazard_settings`, scope: id gunung api), disajikan di `/api/events/v1/hazard-zones` dengan riwayat,
pengembalian versi, ekspor, dan impor yang sama, serta dua izin yang sama dengan pengaturan gunung api. Kodenya adalah
`platform/internal/events/hazard_zones.go`. Peta ini adalah peta perencanaan: menunjukkan ke mana aliran dapat
mencapai, bukan posisinya sekarang.

Isinya `title`, penerbitnya (`source`), tanggal terbit (`issued`), dan paling banyak 12 kawasan (`zones`), yang paling
berbahaya lebih dahulu, masing-masing dengan nama, arti, warna, dan areanya sebagai poligon WGS 84. Pengaturan → Gunung
api → Kawasan rawan bencana membaca berkas GeoJSON, menanyakan atribut mana yang menamai kawasan, dan menerbitkannya
saat disimpan. Ekspor dahulu shapefile sebagai GeoJSON dalam WGS 84. Berkas dengan lebih dari 10.000 titik
disederhanakan, dan halaman menyebutkan pergeseran terbesarnya (mulai dari 5 m); layanan menolak lebih dari 50.000
titik. Kawasan tampil di halaman erupsi, di peta Lahar & hujan, dan di Jaringan & lokasi, yang juga mencantumkan lokasi
dan tautan di setiap kawasan.

## Pengaturan platform di IAM

IAM menyimpan satu dokumen untuk seluruh instalasi di tabel `platform_settings`. Tabel ini berisi satu baris dengan
penghitung versi, bukan tabel settingsdoc. Isinya adalah nama observatorium, nilai bawaan untuk pengguna baru (bahasa,
zona waktu, tema), kontak dukungan, dan pemberitahuan yang ditampilkan di bawah bilah atas.

Setiap pengguna yang sudah masuk dapat membacanya. Halaman masuk membaca sebagian yang bersifat publik (nama dan nilai
bawaan). Hanya pemilik platform yang dapat mengubahnya (`iam.settings.update`). Perubahan harus menyebutkan versi yang
berlaku. Jejak audit mencatat bidang mana yang berubah. Versi lama tidak disimpan.

Bidang-bidangnya adalah `observatory` (`name` hingga 80 karakter, `short_name` hingga 24), `defaults` (`language` `en`
atau `id`, `time_zone` IANA, `theme` `system`, `light`, atau `dark`), `support` (`name`, `email`, `phone`, `url`), dan
`notice` (`text` hingga 300 karakter, `tone` `info` atau `warning`); nilai kosong berarti bawaan produk. Rutenya adalah
`GET /v1/settings/public` (tanpa token; tanpa kontak dan tanpa pemberitahuan), `GET /v1/settings`, dan `PUT /v1/settings`
(409 dengan dokumen yang berlaku jika orang lain menyimpan lebih dulu; penyimpanan yang tidak mengubah apa pun tidak
membuat versi). Shell menampilkan nama singkat di bilah atas ("kaldera" jika tidak diisi) dan di judul jendela, nama lengkap di halaman masuk,
pemberitahuan di bawah bilah atas pada setiap halaman, dan kontak dukungan di bagian Tentang pada panel bantuan. Bahasa
dan tema bawaan berlaku bagi pengguna yang belum memilih sendiri.

## Kosakata jenis peristiwa

Layanan peristiwa menyimpan jenis-jenis peristiwa. Administrator mengelolanya di Pengaturan → Jenis peristiwa: `POST`,
`PUT /v1/event-types/{code}`, `PUT /v1/event-types/order`, dan `DELETE /v1/event-types/{code}`, dengan
`GET /v1/event-types/usage` dan `GET /v1/event-types/changes` (riwayat di `event_type_changes`). Kode terdiri atas 1 sampai
16 huruf kapital, angka, atau `_`, diawali huruf, dan tidak pernah berubah, karena peristiwa, aturan peringatan, dan
pemetaan QuakeML merujuk kepadanya. Sebuah jenis memiliki nama dalam bahasa Inggris dan Indonesia, warna `#rrggbb`, jenis
pengamatan, urutan, dan `active`; jenis yang dinonaktifkan tetap melekat pada peristiwanya, tetapi peristiwa baru tidak
dapat memakainya. Sebuah jenis hanya dapat dihapus jika tidak ada peristiwa yang memakainya, termasuk peristiwa yang sudah
dihapus. `AUTO`, yang ditulis oleh detektor, dapat diganti nama dan warnanya, tetapi tidak pernah dapat dinonaktifkan atau
dihapus.

## Dokumen milik setiap layanan

| Jenis | Layanan | Cakupan | Isi |
|---|---|---|---|
| `qc.tuning` | qc | `default` | ambang tanda, pola teks status, batas SOH, pita PSD derau |
| `health.rules` | health | `platform` | batas kedaluwarsa data, penanggung jawab per lapisan, batas lag Kafka, kemutakhiran produk turunan (canary gateway ada di registri) |
| `alarms.criteria` | alarms | id gunung api | aturan alarm multiparameter, di bawah `/v1/criteria` |
| `registry.inventory` | registry | jaringan FDSN, `region:<id>` | inventaris aliran |
| `deformation.network` | deformation | id gunung api | stasiun acuan, stasiun GNSS, tiltmeter, garis EDM |
| `infrasound.arrays` | infrasound | id gunung api | array, pemrosesan, deteksi, alarm letusan |
| jenis gunung api dan kamera | thermal | id gunung api, id aliran kamera | pencarian dan alarm titik panas, kalibrasi kamera, dan area pengamatan (region of interest) |

Thermal menyimpan kedua jenis dalam satu tabel `settings` dengan kolom `kind` dan menyajikannya di
`/v1/volcanoes/{id}/settings` dan `/v1/cameras/{sid}/settings`. Berkas isi awalnya berjenis `thermal.settings`.

ASL dan similarity tidak memiliki dokumen sendiri. Keduanya membaca bloknya di dokumen gunung api.

## Aplikasi Pengaturan

Aplikasi Pengaturan di konsol (`console/apps/settings`) memiliki lima halaman: Ringkasan, Umum, Jenis peristiwa, Gunung
api, dan Rute peringatan. Halaman Umum mengedit pengaturan platform di IAM.

**Pengaturan → Gunung api** mengedit dokumen gunung api milik layanan peristiwa, satu topik setiap kali: daftar di sisi
halaman mengelompokkan topik ke dalam gunung api, gempa, sinyal kontinu, dan peringatan. `?section=` pada alamat membuka
satu topik, misalnya `noise` atau `repeating`. Halaman ini menampilkan stasiun di peta, model kecepatan sebagai profil
kedalaman, dan pita spektral pada sumbu frekuensi. Satu kali simpan mencakup perubahan di semua topik. Halaman ini
menyimpan melalui `/api/events/v1/settings` dengan versi yang dimuatnya dan mempertahankan bidang yang tidak dieditnya.
Setiap gunung api menampilkan versi, penulis, dan waktunya, riwayat yang dapat dikembalikan ke versi sebelumnya, serta
editor JSON tingkat lanjut. Ekspor dan impor semua gunung api ada di bagian atas. Mengedit memerlukan
`events.settings.update`; tanpa izin itu halaman hanya dapat dibaca.

Aplikasi lain mengedit dokumen layanannya sendiri dengan panel bersama yang sama dari `@openkaldera/sdk`: Kesehatan aliran
(penyetelan QC dan aturan health), Deformasi, dan Infrasonik.

Lihat juga [Model platform](platform-model.md), [Derau dan QC](../seismology/noise-qc.md),
[Termal](../measurements/thermal.md), [Infrasonik](../measurements/infrasound.md), dan [Alarm](../duty/alarms.md).
