<!-- Translated from ../../seismology/asl.md version f5b5004449b0 -->

# Lokasi sumber dari amplitudo

Layanan ASL (`services/asl`, Python dengan NumPy dan SciPy, port 8122) menentukan lokasi sumber yang awalnya tidak jelas
(guguran, awan panas, lahar, tremor) dari peluruhan amplitudo antar-stasiun, dan menghitung perpindahan tereduksi (DR)
per stasiun dan menit. Tampilannya di konsol adalah halaman Sumber seismik dan Faktor tapak dalam aplikasi Amplitudo &
spektrum (`console/apps/rsam`, `src/asl`). API-nya adalah `contracts/openapi/asl.yaml`; konsol mengaksesnya di
`/api/asl/`.

## Masukan dan keluaran

- **Bentuk gelombang dan stasiun:** FDSN dataselect dan station dengan respons lengkap, sebagai `service:asl`, pada
  stasiun ASL gunung api.
- **Medan:** adegan gunung api dari kembaran digital (`ASL_TWIN_URL`) memberikan ketinggian simpul dari model
  elevasinya. Tanpa itu, grid berupa kerucut melalui puncak dan stasiun-stasiun. Lihat [twin.md](../analysis/twin.md).
- **Peristiwa:** kalibrasi membaca peristiwa berlokasi yang dipilih dari layanan peristiwa.
- **Aliran turunan:** DR diterbitkan dengan stream append sebagai `<NET>.<STA>.DR.UXB` (gelombang badan) dan `DR.UXS`
  (gelombang permukaan), dalam satuan 0,01 cm², hanya untuk stasiun yang aliran DR-nya ada di registri aliran (dibaca
  ulang setiap sepuluh menit).
- **Postgres** (`ASL_DATABASE_URL`): `locations` (satu per jendela, dengan misfit dan elips), `dr`, `calibrations`, dan
  `audit`.
- **Pembaca:** layanan alarm menanyakan `GET /v1/alarms` (`ALARMS_ASL_URL`) dan memunculkan satu alarm tinggi per gunung
  api. Lihat [alarms.md](../duty/alarms.md).

## Lokasi

Pemimpin menghitung jendela setiap gunung api yang aktif (`window_s`, setiap `step_s`), `lag_s` setelah jendela itu
berakhir, dan melanjutkan dari `ASL_STATE`. Untuk setiap stasiun, kanalnya dikoreksi menjadi kecepatan, difilter lolos
pita (`band_hz`), dan diintegralkan menjadi perpindahan. Amplitudo sebuah jendela adalah RMS-nya, dan hanya
dipertahankan jika 90 % jendela itu memiliki data.

Grid berpusat di `location.summit`, `grid.half_width_km` ke setiap sisi dengan jarak `grid.spacing_m`, dalam kerangka
lokal yang dipakai kembaran digital dan layanan deformasi. Model di simpul g untuk stasiun i adalah

`A_i = A0 · S_i · exp(-B r) / r^n`, dengan `B = π f / (Q β)`,

dengan `S_i` faktor tapak stasiun, r jarak miring, n 0,5 untuk gelombang permukaan atau 1 untuk gelombang badan
(`wave`), `Q` faktor kualitas, `β` kecepatan gelombang (`speed_km_s`), dan f frekuensi tengah pita. Dalam log amplitudo,
A0 di setiap simpul adalah rata-rata residu stasiun, dan misfit-nya adalah jumlah kuadrat residu itu. Stasiun yang tidak
memiliki amplitudo dalam sebuah jendela tidak disertakan di jendela itu; satu jendela memerlukan `min_stations`. Elips
1-sigma berasal dari permukaan misfit, dengan setiap simpul diberi bobot `exp(-(SSR - SSR_min) / (2σ²))`.

## Perpindahan tereduksi

DR dinyatakan dalam bentuk RMS, dalam cm²: `DR_b = A_rms · r` untuk gelombang badan dan `DR_s = A_rms · sqrt(r λ)`,
`λ = β / f`, untuk gelombang permukaan. Jaraknya diukur ke sumber terlokasi pada menit itu jika berada di dalam grid,
jika tidak, ke puncak. API memberikan DR setiap stasiun dan median jaringan.

**Alarm.** Jika `dr.alarm_cm2` di atas 0, median DR jaringan (dalam bentuk yang disebut `wave`) diambil untuk setiap
menit dari `dr.alarm_minutes` menit terakhir; alarm berlaku selama median dari nilai-nilai itu berada pada atau di atas
ambang.

## Kalibrasi faktor tapak

Peninjau memilih 2 sampai 200 peristiwa berlokasi dan mengantrekan sebuah kalibrasi. Untuk setiap peristiwa, jendela
koda dimulai `lapse_factor` (2) kali waktu tempuh S ke stasiun terjauh setelah waktu asal, sekurangnya `min_lapse_s`
(10), dan berlangsung selama `window_s` (5). RMS kecepatannya dalam pita ASL memberikan `log A_ij = c_j + s_i`, yang
diselesaikan dengan kuadrat terkecil dengan rata-rata s semua stasiun nol, sehingga rata-rata geometrik faktornya 1.
Replika mana pun dapat menjalankan kalibrasi dalam antrean.

Peninjau menerima atau menolak kalibrasi yang sudah selesai. Layanan mencatat keputusannya; jika diterima, konsol
menulis faktor-faktornya ke `asl.site_factors` gunung api melalui API pengaturan layanan peristiwa, sebagai versi baru
dengan catatan yang menyebut kalibrasinya. Kalibrasi tetap disimpan sebagai catatan.

## Pengaturan

Blok `asl` dalam dokumen pengaturan setiap gunung api di layanan peristiwa
(`platform/internal/events/volcano_settings.go`), disunting di Pengaturan → Gunung api (lihat
[../architecture/settings.md](../architecture/settings.md)). Nilai bawaan diisi saat disimpan:
- `enabled`; `stations` (bawaan semua stasiun gunung api), `channel` (HHZ), `band_hz` ([5, 10]), `window_s` dan `step_s`
  (60, dari 10 sampai 600), `lag_s` (120);
- `wave` (surface atau body), `q` (50, dari 5 sampai 2000), `speed_km_s` (1,5, dari 0,1 sampai 6), `min_stations` (4,
  sekurangnya 3);
- `site_factors` (per stasiun, dari 0,05 sampai 20; bawaan 1);
- `grid`: `half_width_km` (6), `spacing_m` (120), 3 sampai 401 simpul per sisi;
- `dr`: `enabled` (true), `alarm_cm2` (0, tanpa alarm), `alarm_minutes` (10).

ASL atau DR memerlukan `location.summit` dalam pengaturan gunung api.

Variabel lingkungan, didaftar di bagian awal `asl/cli.py`: `ASL_ADDR` (:8122), `ASL_DATABASE_URL` atau
`ASL_STORE=memory`, `ASL_MIGRATE` (auto atau check), `ASL_IAM_URL`, `ASL_TWIN_URL`, `ASL_STATE` (`.state/asl.json`),
`KALDERA_TOKEN`, `KALDERA_FDSN_URL`, `KALDERA_EVENTS_URL`, `KALDERA_INGEST_URL`, `KALDERA_PRODUCER`, `LEADER_LEASE` dan
`POD_NAME`, `SHUTDOWN_DRAIN_DELAY`, `LOG_FORMAT`, `LOG_LEVEL`. Dengan `KALDERA_ENV=production`, kredensial pengembangan
ditolak.

## Izin

Bagian `asl.*` dalam `contracts/authz/permissions.yaml`, pada platform (lihat
[../architecture/auth.md](../architecture/auth.md)):
- `asl.sources.read` (pembaca): gunung api, grid, lintasan, permukaan misfit, DR, kalibrasi, alarm;
- `asl.calibrations.run` (peninjau): mengantrekan dan meninjau kalibrasi.

Layanan ini bertanya kepada IAM untuk setiap permintaan (`ASL_IAM_URL`). Aplikasi Amplitudo & spektrum mendeklarasikan
keduanya, serta `events.settings.update` untuk menulis faktor tapak yang diterima. Sebagai `service:asl`, layanan ini
memanggil `events.events.get`, `fdsnws.stations.read`, `fdsnws.streams.read`, `ingest.streams.append`, dan
`twin.volcanoes.read` (`service.yaml`).

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` menerbitkan token `service:asl` dan menjalankan `app.py serve` jika
  `SCI_PYTHON` diisi, dengan kembaran digital sebagai sumber data medan. Lihat
  [../getting-started/running.md](../getting-started/running.md). Perintah lainnya: `app.py migrate`,
  `app.py once --volcano V --start T0 --end T1`, `app.py bench` (satu jam jendela 1 menit pada grid 100×100).
- **Pengujian:** `cd services/asl && pytest -q tests`: sumber sintetis dengan posisi yang diketahui, DR terhadap
  perhitungan tangan, normalisasi koda; `test_store_pg.py` memerlukan `TEST_POSTGRES_URL`; `test_contract.py` memeriksa
  kontrak. `make python-check` menambahkan ruff dan mypy. Lihat
  [../getting-started/testing.md](../getting-started/testing.md).
- **Ujung ke ujung:** `make e2e-asl` (`scripts/e2e/asl.sh`) terhadap demo: izin, lintasan, DR dan aliran turunannya di
  FDSN, aturan-aturannya, serta sebuah kalibrasi yang dijalankan lalu ditolak.
- **Di kluster:** `deploy/k8s/base/asl`: sebuah Job migrasi, lalu dua replika dengan `ASL_MIGRATE=check` dan pemilihan
  pemimpin. Rahasianya `asl-database` dan `asl-service-token`.
