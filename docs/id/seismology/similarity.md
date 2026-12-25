<!-- Translated from ../../seismology/similarity.md version ebbce06a4f30 -->

# Kemiripan bentuk gelombang

Layanan kemiripan (`services/similarity`, Python dengan NumPy dan SciPy, port 8121) dan aplikasi Gempa berulang di
konsol (`console/apps/similarity`). Layanan ini mengelompokkan peristiwa berulang menjadi keluarga multiplet dengan
korelasi silang pada stasiun acuan setiap gunung api, memindai data kontinu dengan templat, melaporkan deteksi templat
ke katalog dengan cara yang sama seperti detektor, dan memunculkan alarm ketika laju sebuah keluarga melonjak. API-nya
adalah `contracts/openapi/similarity.yaml`; konsol mengaksesnya di `/api/similarity/`.

## Masukan dan keluaran

- **Katalog:** pemimpin mengikuti aliran perubahan katalog utama (`/v1/events/stream`). Peristiwa dari gunung api yang
  kemiripannya aktif diproses setelah lokasinya ditentukan, diproses lagi ketika pick atau origin-nya berubah, dan
  dilupakan ketika dihapus. Saat start dan setelah koneksi terputus, layanan mengejar `SIMILARITY_BACKFILL_HOURS` (72)
  ke belakang.
- **Bentuk gelombang dan stasiun:** FDSN dataselect dan station, sebagai `service:similarity`.
- **Penulisan ke katalog:** deteksi templat dikirim sebagai peristiwa AUTO, otomatis, dan berstatus awal dengan
  `post_automatic` dari SDK (metode `template-v1`, catatan yang menyebut templat, keluarga, dan korelasinya, serta satu
  pick per stasiun yang cocok). Peristiwa otomatis dari detektor lain yang bertumpang tindih digabungi. Peristiwa
  bertumpang tindih yang dibuat atau dikonfirmasi analis dibiarkan; deteksi hanya mencatatnya.
- **Postgres** (`SIMILARITY_DATABASE_URL`): `events`, `windows` (satu jendela float32 yang sudah difilter lolos pita per
  peristiwa dan stasiun acuan), `pairs`, `families`, `memberships`, `templates`, `template_samples`, `runs`,
  `detections`, `traces`, `alarm_history`, dan `audit`.
- **Pembaca:** layanan alarm menanyakan `GET /v1/alarms` (`ALARMS_SIMILARITY_URL`) dan memunculkan satu alarm sedang per
  keluarga. Aplikasi Peristiwa seismik membaca `GET /v1/events/{id}` untuk keluarga sebuah peristiwa dan peristiwa
  dengan korelasi terbaik (lihat [seismic.md](seismic.md)). Lihat [alarms.md](../duty/alarms.md).

## Keluarga

Setiap peristiwa berlokasi mendapat satu jendela per stasiun acuan, berpatokan pada pick stasiun itu untuk `phase`
gunung api tersebut (P atau S). Stasiun tanpa pick itu berpatokan pada waktu tiba yang diprediksi dari origin (kecepatan
homogen dari pengaturan lokasi gunung api) dan ditandai sebagai prediksi. Jendela dipotong dari rentang lebih panjang
yang sudah dihilangkan trennya, diberi taper, dan difilter lolos pita, sehingga efek tepi filter jatuh di luarnya.

Setiap peristiwa dikorelasikan dengan peristiwa gunung api itu dalam `lookback_days` sebelum dan sesudahnya. Koefisien
sebuah pasangan adalah puncak korelasi silang ternormalisasi dalam `±max_lag_s`; nilai jaringan adalah rata-rata dari
stasiun yang dimiliki kedua peristiwa. Pasangan bernilai 0,5 atau lebih disimpan, sehingga keluarga dapat disusun ulang
pada ambang berapa pun mulai 0,5.

Dua peristiwa ditautkan jika nilai jaringannya sekurangnya `cc_threshold` pada sekurangnya `min_stations` stasiun.
Keluarga adalah komponen terhubung dengan dua peristiwa atau lebih (single linkage), sehingga hasilnya tidak bergantung
pada urutan kedatangan. Id keluarga bertahan antar-perhitungan ulang: sebuah komponen mempertahankan id keluarga lama
yang paling banyak berbagi anggota dengannya; keluarga yang diserapnya dicatat sebagai digabungkan ke dalamnya.

Mengubah stasiun, kanal, pita, fase, atau jendela mengubah signature-nya dan peristiwa diproses ulang. Perubahan ambang
menyusun ulang keluarga dari pasangan yang tersimpan. Peninjau dapat memberi label pada keluarga dan mengelompokkan
ulang sebuah gunung api.

## Pencocokan templat

Templat adalah tumpukan sebuah keluarga (anggotanya diselaraskan pada peristiwa induk) atau satu peristiwa. Pemindaian
mengolah data kontinu satu jam setiap kali: korelasi setiap stasiun digeser menurut moveout-nya, lalu stasiun-stasiun
dirata-ratakan. Deteksi adalah puncak di atas median + `match.mad_multiplier`·MAD dari tumpukan potongan itu, pada
sekurangnya `match.min_stations` stasiun. Dari deteksi yang berjarak lebih dekat daripada panjang templat, yang lebih
tinggi dipertahankan. Rasio amplitudo terhadap peristiwa templat disimpan, sehingga magnitudo relatif adalah log10-nya.

- **Proses batch:** peninjau mengantrekan templat (sampai 20) untuk rentang paling lama 31 hari yang berakhir paling
  lambat saat ini, dan memilih apakah proses itu mengirim peristiwa. Replika mana pun dapat mengambil proses dalam
  antrean.
- **Kontinu:** untuk setiap gunung api, pemimpin memindai dengan templat aktifnya setiap `SIMILARITY_CONTINUOUS_EVERY`
  detik (60; 0 mematikannya), `match.lag_s` di belakang waktu sekarang. Deteksi ini dikirim ke katalog.

Deteksi yang sudah dibuat templat yang sama dalam rentang panjangnya tidak diulang. Peninjau dapat menarik kembali
peristiwa yang dikirim oleh proses yang sudah selesai: hanya peristiwa yang masih milik layanan sendiri (otomatis,
berstatus awal, hanya `template-v1`) yang dihapus, dan deteksinya ditandai sebagai ditarik kembali.

## Alarm

Untuk setiap keluarga, peristiwa dalam `alarm.window_h` jam terakhir (anggota, dan deteksi yang bukan anggota)
dibandingkan dengan lajunya selama `alarm.baseline_days` sebelumnya, yang diskalakan ke satu jendela. Alarm berlaku
selama jumlahnya sekurangnya `alarm.min_events` dan sekurangnya `alarm.factor` kali baseline. Pemimpin mencatat awal dan
akhir alarm setiap menit.

## Pengaturan

Blok `similarity` dalam dokumen pengaturan setiap gunung api di layanan peristiwa
(`platform/internal/events/volcano_settings.go`), disunting di Pengaturan → Gunung api (lihat
[../architecture/settings.md](../architecture/settings.md)). Nilai bawaan diisi saat disimpan:
- `enabled`; `stations` (bawaan semua stasiun gunung api), `channel` (HHZ), `band_hz` ([2, 10]), `phase` (P), `pre_s`
  0,5 dan `post_s` 4 (jendela paling lama 30 s), `max_lag_s` (0,5), `cc_threshold` (0,8, dari 0,5 sampai 0,99),
  `min_stations` (2), `lookback_days` (30);
- `match`: `mad_multiplier` (9), `min_stations` (seperti di atas), `lag_s` (120);
- `alarm`: `window_h` (6), `baseline_days` (7), `factor` (4), `min_events` (5).

Variabel lingkungan, didaftar di bagian awal `similarity/cli.py`: `SIMILARITY_ADDR` (:8121), `SIMILARITY_DATABASE_URL`
atau `SIMILARITY_STORE=memory`, `SIMILARITY_MIGRATE` (auto atau check), `SIMILARITY_IAM_URL`,
`SIMILARITY_BACKFILL_HOURS`, `SIMILARITY_CONTINUOUS_EVERY`, `KALDERA_TOKEN`, `KALDERA_FDSN_URL`, `KALDERA_EVENTS_URL`,
`LEADER_LEASE` dan `POD_NAME`, `SHUTDOWN_DRAIN_DELAY`, `LOG_FORMAT`, `LOG_LEVEL`. Dengan `KALDERA_ENV=production`,
kredensial pengembangan ditolak.

## Izin

Bagian `similarity.*` dalam `contracts/authz/permissions.yaml`, semuanya pada platform (lihat
[../architecture/auth.md](../architecture/auth.md)):
- `similarity.families.read` (pembaca): keluarga, bentuk gelombang, matriks, laju, templat, proses, deteksi, alarm;
- `similarity.families.update` (peninjau): label dan pengelompokan ulang;
- `similarity.templates.update` (peninjau): templat dan proses batch;
- `similarity.detections.retract` (peninjau): menarik kembali peristiwa dari sebuah proses.

Layanan ini bertanya kepada IAM untuk setiap permintaan dengan token pemanggil (`GET /v1/me/permissions`); jika IAM
tidak menjawab, hasilnya 503. Aplikasi Gempa berulang mendeklarasikan keempat izin ini dan `fdsnws.streams.read`;
aplikasi Peristiwa seismik mendeklarasikan `similarity.families.read`. Sebagai `service:similarity`, layanan ini
memanggil `events.catalogues.get`, `events.eventTypes.list`, `events.events.create`, `events.events.get`,
`events.events.update`, `fdsnws.stations.read`, dan `fdsnws.streams.read` (`service.yaml`): pembaca pada platform,
analis di main.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` menerbitkan token `service:similarity` dan menjalankan `app.py serve`
  jika `SCI_PYTHON` diisi; simulator membuat sumber yang berulang. Lihat
  [../getting-started/running.md](../getting-started/running.md). Perintah lainnya: `app.py migrate`,
  `app.py backfill --days 7 [--volcano V] [--force]`, `app.py bench --hours 24`.
- **Pengujian:** `cd services/similarity && pytest -q tests` (pengulangan sintetis dengan keluarga dan kecocokan templat
  yang diketahui; `test_store_pg.py` memerlukan `TEST_POSTGRES_URL`; `test_contract.py` memeriksa kontrak).
  `make python-check` menambahkan ruff dan mypy. Lihat [../getting-started/testing.md](../getting-started/testing.md).
- **Ujung ke ujung:** `make e2e-similarity` (`scripts/e2e/similarity.sh`) terhadap demo: izin, pengaturan, keluarga,
  sebuah templat, proses batch yang mengirim tanpa menggandakan peristiwa, penarikan kembali, dan sumber di papan alarm.
- **Di kluster:** `deploy/k8s/base/similarity`: sebuah Job migrasi, lalu dua replika dengan `SIMILARITY_MIGRATE=check`.
  Rahasianya `similarity-database` dan `similarity-service-token`.
