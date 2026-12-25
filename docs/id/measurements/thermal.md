<!-- Translated from ../../measurements/thermal.md version ba394ee0db22 -->

# Termal

Layanan termal (`services/thermal`, Python, port 8125) dan aplikasi Termal di konsol (`console/apps/thermal`). Cakupannya
adalah suhu di wilayah yang diamati (region of interest) pada foto kamera termal, titik panas satelit (FIRMS
MODIS dan VIIRS) dengan daya radiasi vulkaniknya, dan produk InSAR yang diimpor, yang ditampilkan konsol di aplikasi Deformasi. Termal juga menjadi salah satu sumber
papan alarm. API-nya adalah `contracts/openapi/thermal.yaml`.

## Masukan dan keluaran

- **Foto kamera:** kamera adalah aliran gambar platform yang bersifat termal (sensor bernama thermal, atau kanal yang
  berakhiran T) atau yang memiliki dokumen kamera di sini. Pengumpul membaca bingkai baru melalui API data sebagai
  `service:thermal`, setiap `THERMAL_POLL_EVERY` detik (30). Saat pertama kali menemukan sebuah kamera, pengumpul mundur
  sejauh `THERMAL_BACKFILL_HOURS` (6) jam. Setiap bingkai yang diperiksanya dicatat, sehingga tidak ada bingkai yang
  diproses dua kali.
- **Registri:** gunung api setiap kamera (lokasi stasiunnya) dan puncak setiap gunung api.
- **Titik panas:** CSV FIRMS yang diunggah oleh seseorang (`POST /v1/hotspots/import`, atau `app.py import-hotspots`
  dari shell). Ada pula pengambil daring opsional (`THERMAL_FIRMS_FETCH=on`), yang secara bawaan mati karena
  lokasi-lokasinya terisolasi dari internet.
- **InSAR:** sebuah GeoTIFF atau ZIP berisi GeoTIFF pada grid WGS 84, misalnya interferogram LiCSAR atau epok LiCSBAS
  (`POST /v1/insar/import`, atau `app.py import-insar`). Nama setiap berkas memberikan tanggalnya atau kedua tanggalnya.
- **Postgres** (`THERMAL_DATABASE_URL`): `settings`, `frames`, `roi_samples`, `hotspots`, `hotspot_imports`,
  `insar_datasets`, `insar_epochs`, dan `alarm_history`.
- **Penyimpanan objek** (bucket `thermal`): raster InSAR asli dan grid yang diperkecil (paling banyak 256 sel di sisi
  panjangnya), yang digambar oleh konsol dan menjadi sumber pembacaan profil.
- **Pembaca:** layanan alarm membaca `GET /v1/alarms` secara berkala (`ALARMS_THERMAL_URL`). Kembaran digital membaca
  ringkasannya (`TWIN_THERMAL_URL`, lihat [twin.md](../analysis/twin.md)).

## Suhu kamera

Bingkai radiometrik memberikan satu nilai untuk setiap piksel: hitungan PGM atau TIFF 16-bit yang diskalakan dengan
`scale` dan `offset` kamera (bawaan 0,01 K per hitungan), atau TIFF float yang sudah dalam °C. Bingkai palet (JPEG)
dipetakan balik melalui palet kamera (`ironbow`, `white_hot`, `black_hot`). Rentang suhunya berasal dari komentar JPEG
bingkai (`kal-thermal palette=ironbow min=12.5 max=420`) atau dari `span_c` kamera. Median 3 × 3 diterapkan lebih
dahulu.

Setiap wilayah adalah poligon dalam pecahan ukuran gambar. Untuk setiap bingkai, wilayah mencatat nilai maksimum,
rata-rata, dan persentil ke-95. Seluruh gambar adalah wilayah `frame`. Sebuah cuplikan disebut anomali bila metrik yang
dipilih untuk wilayah itu berada `anomaly_z` simpangan robust di atas median `baseline_h` jam sebelumnya, setelah
baseline berisi `min_baseline` cuplikan. Simpangannya adalah MAD terskala, sedikitnya 0,5 °C.

## Titik panas

Sebuah catatan FIRMS menjadi milik gunung api terdekat yang `radius_km`-nya mencakupnya dan yang `min_confidence`-nya
dipenuhinya. VRP sebuah lintasan satelit adalah jumlah daya radiasi api piksel-pikselnya. Energi yang diradiasikan
adalah integral trapesium dari VRP puncak harian. Data ganda dalam impor dihilangkan.

## Alarm

`GET /v1/alarms` mengembalikan kondisi yang sedang berlaku:
- `roi_threshold` (peringatan): cuplikan segar terbaru sebuah wilayah berada pada atau di atas `threshold_c`-nya;
- `roi_anomaly` (waspada): cuplikan segar terbaru sebuah wilayah bersifat anomali;
- `hotspot` (waspada, atau peringatan pada `warning_vrp_mw`): titik panas di dekat gunung api yang direkam dalam
  `new_within_h` jam terakhir.

Sebuah cuplikan dianggap segar selama `stale_after_min`. Pemimpin mencatat awal dan akhir kondisi di `alarm_history`.
Layanan alarm memunculkan waspada sebagai sedang dan peringatan sebagai tinggi (lihat [alarms.md](../duty/alarms.md)).

## Pengaturan

Pengaturan adalah dokumen berversi di basis data layanan sendiri, dengan siapa, kapan, dan mengapa untuk setiap
perubahan:
- **Gunung api** (cakupan: id gunung api): `hotspots` (`radius_km` 10, `min_confidence` nominal,
  `alarm.enabled`, `alarm.new_within_h` 24, `alarm.warning_vrp_mw` 50) dan nilai bawaan `cameras` (`baseline_h` 72,
  `anomaly_z` 4, `min_baseline` 12, `stale_after_min` 60).
- **Kamera** (cakupan: id aliran): `enabled`, `volcano`, `label`, `input` (auto, radiometric, atau palette), `palette`,
  `span_c`, `scale`, `offset`, `baseline_h` dan `anomaly_z` miliknya sendiri, dan `rois`-nya (id, label, jenis, poligon,
  metrik, `threshold_c`).

Pengaturan gunung api disunting di halaman Pengaturan aplikasi Termal. Wilayah digambar di halaman kamera. Pada saat
pertama kali dimulai, `THERMAL_SEED` (`deploy/local/config/thermal.json`) memberikan isi awalnya. Lihat
[../architecture/settings.md](../architecture/settings.md).

Variabel lingkungan lainnya didaftar di bagian atas `services/thermal/thermal/cli.py`: `THERMAL_ADDR`,
`THERMAL_STORE=memory`, `THERMAL_MIGRATE`, `THERMAL_IAM_URL`, `THERMAL_MAX_UPLOAD_MB` (512), `THERMAL_OBJECTS=memory`
atau variabel `S3_*`, pengaturan pengambil `THERMAL_FIRMS_*`, `KALDERA_TOKEN`, `KALDERA_DATA_URL`,
`KALDERA_REGISTRY_URL`, `LEADER_LEASE`, dan `POD_NAME`. Hanya pemimpin yang memproses bingkai, mencatat alarm, dan
mengambil data. Setiap replika melayani API.

## Izin

Izin-izin ini ada di bagian `thermal.*` di `contracts/authz/permissions.yaml`, semuanya pada platform (lihat
[../architecture/auth.md](../architecture/auth.md)):
- `thermal.data.read` (pembaca): semua yang dapat dibaca;
- `thermal.cameras.update` (analis): pengaturan kamera dan wilayah;
- `thermal.hotspots.import` dan `thermal.insar.import` (kontributor): impor, dan penghapusan dataset InSAR;
- `thermal.settings.update` (peninjau): pengaturan gunung api.

Layanan bertanya kepada IAM untuk setiap permintaan (`THERMAL_IAM_URL`). Aplikasi Termal mendeklarasikan kelima izin ini
dan `registry.network.read`. Layanannya sendiri memerlukan `registry.network.read` dan `dataapi.segments.read` sebagai
`service:thermal`.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` menjalankannya dengan kamera termal demo, pengaturan dari
  `deploy/local/config/thermal.json`, dan raster di bucket S3 lokal `thermal`. `python app.py samples --lon
  --lat --out` menulis `hotspots.csv` dan `insar.zip` sintetis.
- **Pengujian:** `cd services/thermal && pytest -q tests` (`make python-check` juga menjalankan ruff dan mypy).
  `test_store_pg.py` memerlukan `TEST_POSTGRES_URL`. Lihat
  [../getting-started/testing.md](../getting-started/testing.md).
- **Ujung ke ujung:** `make e2e-thermal` (`scripts/e2e/thermal.sh`) berjalan terhadap demo. Pengujian ini menggambar
  wilayah yang memunculkan alarm di papan lalu menyelesaikannya, mengimpor contoh FIRMS dan InSAR, dan mengubah
  pengaturan sebuah gunung api. `make e2e-twin-thermal` memeriksa bagian termal kembaran digital terhadap layanan ini.
- **Di kluster:** `deploy/k8s/base/thermal`, dengan Job migrasi dan pemilihan pemimpin.
