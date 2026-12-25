<!-- Translated from ../../analysis/forecast.md version 2a27399f6c35 -->

# Prakiraan

Layanan prakiraan (`services/forecast`, Python, port 8124) dan aplikasi Prakiraan di konsol (`console/apps/forecast`).
Layanan ini menyediakan dua alat: prakiraan kegagalan dengan metode laju terbalik, dan dv/v dari korelasi derau ambien.
Aplikasinya menambahkan kriteria alarm multiparameter, yang merupakan milik layanan alarm. Hasilnya adalah pendukung
keputusan, dan tidak pernah menjadi prediksi untuk ditindaklanjuti sendiri. API-nya adalah
`contracts/openapi/forecast.yaml`.

## Masukan dan keluaran

- **Layanan events:** jumlah peristiwa per jam (`/v1/seismicity`) dan pengaturan gunung api, yang memuat blok `noise`.
- **fdsnws:** RSAM (`RS.UXZ`) dan perpindahan tereduksi (`DR.UXS`, disimpan dalam 0,01 cm²) per stasiun, serta waveform
  sepanjang hari dari stasiun-stasiun derau melalui FDSN dataselect.
- **Layanan deformasi:** tilt (`/v1/tilt/series`, `FORECAST_DEFORMATION_URL`). Lihat [deformation.md](../measurements/deformation.md).
- **Postgres** (`FORECAST_DATABASE_URL`):
  - `fits`: prakiraan kegagalan yang tersimpan;
  - `ccfs`: fungsi korelasi harian, float16 dan terkompresi, beberapa kilobyte per pasangan dan hari;
  - `dvv`: deret dv/v per pasangan;
  - `recompute`: permintaan untuk mengorelasikan ulang hari-hari sebuah gunung api.
- **Alarm:** layanan alarm membaca `GET /v1/dvv/pairs` dan `GET /v1/dvv/series` (`ALARMS_FORECAST_URL`). dv/v adalah
  salah satu masukan kriteria multiparameter (lihat [alarms.md](../duty/alarms.md)).

Layanan membaca semua ini sebagai principal-nya sendiri, `service:forecast`.

## Prakiraan kegagalan

Prekursor yang makin cepat menuju kegagalan mengikuti laju = k (tf − t)^(−p) (Voight; Kilburn). Masukannya adalah salah
satu dari:
- `event_rate` (peristiwa/jam);
- `rsam` atau `dr` untuk sebuah stasiun;
- `tilt_rate` (µrad/hari), laju harian tilt radial.

Deretnya dibagi ke dalam bin, lalu dicocokkan dengan salah satu atau kedua metode:
- **linear:** kuadrat terkecil dari 1/laju terhadap waktu. tf adalah titik saat garis mencapai nol. Selang 95 %-nya
  berasal dari kovarians regresi.
- **mle:** kemungkinan maksimum (maximum likelihood) dengan p yang dicocokkan (0,5 sampai 2) atau tetap. Jumlah
  peristiwa diperlakukan sebagai Poisson, dan amplitudo sebagai sebaran lognormal di sekitar hukum itu. Selang 95 %
  adalah daerah tempat profil log-likelihood berada dalam 1,92 dari nilai terbaiknya.

Hindcast mencocokkan ulang data sampai waktu potong yang lebih awal. Prakiraan-prakiraan itu dibandingkan dengan
prakiraan akhir, atau dengan waktu kegagalan yang teramati bila diberikan. `POST /v1/ffm/preview` menghitung tanpa
menyimpan. `POST /v1/ffm/fits` menyimpan hasil pencocokan beserta masukan, parameter, dan hasilnya.

## dv/v

Pekerjaan derau berjalan setiap `FORECAST_NOISE_EVERY` detik (900; 0 mematikannya), hanya di pemimpin. Untuk setiap
gunung api yang deraunya diaktifkan, pekerjaan ini melakukan tiga hal:
1. Mengorelasikan setiap hari lengkap dalam jendela lookback yang belum dimiliki sebuah pasangan, paling banyak
   `FORECAST_NOISE_DAYS` (7) per putaran. Pasangan `NET.A-NET.B` dikorelasi-silangkan. Stasiun tunggal `NET.A`
   diautokorelasikan.
2. Menyiapkan setiap hari dengan cara yang sama: detrend, band-pass, desimasi, pemotongan pada 3 RMS, one-bit, dan
   whitening. Hari itu dipotong menjadi jendela 30 menit, dan korelasinya ditumpuk dalam ±`max_lag_s`.
3. Mengukur ulang dv/v pasangan itu dengan peregangan (Sens-Schönfelder dan Wegler), dengan galat menurut Weaver dkk.
   Acuannya adalah tumpukan `reference_days` hari tersimpan yang pertama, atau semuanya. Acuan itu diregangkan terhadap
   tumpukan bergerak `stack_days` dalam jendela `coda_s`, sampai `max_stretch`.

Hari yang datanya masih kurang dua hari setelah hari itu berakhir disimpan kosong, sehingga tidak dibaca lagi. Mengubah
kanal, pita frekuensi, atau lag akan mengubah penanda (signature) pengaturan, dan hari-hari itu dibuat ulang.
`POST /v1/dvv/recompute` meminta agar hari-hari sebuah gunung api dibuat ulang mulai dari tanggal tertentu.

## Pengaturan

Pengaturan dv/v adalah blok `noise` pada pengaturan setiap gunung api di layanan events
(`platform/internal/events/volcano_noise.go`). Layanan events memvalidasinya dan mengisi nilai bawaannya. Anda
menyuntingnya di Pengaturan → Gunung api. Isiannya adalah:
- `enabled`;
- `pairs` (di antara stasiun gunung api itu);
- `channel` (HHZ);
- `band_hz` ([0.5, 2]);
- `max_lag_s` (30);
- `coda_s` ([5, 25]);
- `stack_days` (5);
- `reference_days` (0: setiap hari);
- `max_stretch` (0,02);
- `lookback_days` (30).

Layanan mengikuti perubahan melalui `VolcanoSettings` dari SDK. Lihat
[../architecture/settings.md](../architecture/settings.md).

Variabel lingkungan didaftar di bagian atas `services/forecast/forecast/cli.py`: `FORECAST_ADDR`,
`FORECAST_DATABASE_URL` atau `FORECAST_STORE=memory`, `FORECAST_MIGRATE`, `FORECAST_IAM_URL`,
`FORECAST_DEFORMATION_URL`, `FORECAST_NOISE_EVERY`, `FORECAST_NOISE_DAYS`, `KALDERA_TOKEN`, `KALDERA_FDSN_URL`,
`KALDERA_EVENTS_URL`, `LEADER_LEASE`, dan `POD_NAME`.

## Izin

Izin-izin ini ada di bagian `forecast.*` di `contracts/authz/permissions.yaml`, semuanya pada platform (lihat
[../architecture/auth.md](../architecture/auth.md)):
- `forecast.data.read` (pembaca): gunung api, masukan, pratinjau, hasil pencocokan, dan dv/v;
- `forecast.fits.update` (peninjau): menyimpan dan menghapus hasil pencocokan;
- `forecast.settings.update` (peninjau): permintaan penghitungan ulang.

Layanan bertanya kepada IAM untuk setiap permintaan (`FORECAST_IAM_URL`). Aplikasi Prakiraan mendeklarasikan ketiga izin
ini, ditambah `alarms.alarms.read` dan `alarms.settings.update` untuk halaman kriteria, serta `events.catalogues.get`
dan `deformation.solutions.read`. `service:forecast` memerlukan `events.catalogues.get`, `fdsnws.stations.read`,
`fdsnws.streams.read`, dan `deformation.solutions.read` (`services/forecast/service.yaml`).

## Di konsol

Aplikasi Prakiraan memiliki empat halaman: ringkasan, Kriteria alarm (kriteria multiparameter layanan alarm dengan uji
balik), Prakiraan kegagalan (plot laju terbalik, hasil pencocokan, dan hindcast), dan dv/v (pasangan, deret gabungan,
dan korelasi harian).

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` menjalankannya di :8124 bila `SCI_PYTHON` diisi, dengan
  `FORECAST_NOISE_EVERY=300`. Untuk percobaan cepat, jalankan
  `FORECAST_STORE=memory KALDERA_TOKEN=... python app.py serve`. `python app.py bench` mengukur waktu untuk satu
  pasangan stasiun selama satu hari.
- **Pengujian:** `cd services/forecast && pytest -q tests` (`make python-check` juga menjalankan ruff dan mypy).
  Pengujiannya mencakup pencocokan, dv/v, masukan, pekerjaan derau, HTTP, dan kontrak. `test_store_pg.py` memerlukan
  `TEST_POSTGRES_URL`. Lihat [../getting-started/testing.md](../getting-started/testing.md).
- **Ujung ke ujung:** `make e2e-forecast` (`scripts/e2e/forecast.sh`) berjalan terhadap demo. Cakupannya: izin,
  pratinjau, hasil pencocokan yang disimpan beserta hindcast-nya, dv/v, dan permintaan penghitungan ulang. Pengujian ini
  juga mencakup sebuah aturan kriteria di layanan alarm: uji baliknya, alarm yang dimunculkannya di papan, dan
  selesainya alarm itu setelah pengembalian ke versi sebelumnya.
- **Di kluster:** `deploy/k8s/base/forecast`.
