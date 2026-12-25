<!-- Translated from ../../measurements/infrasound.md version 65537d1f1968 -->

# Infrasonik dan pelacakan kubah lava

Layanan infrasonik (`services/infrasound`, Python, port 8126) mengerjakan dua hal. Layanan ini mengolah larik infrasonik
menjadi back-azimuth, kecepatan semu, serta deteksi letusan dan hembusan gas dari lubang letusan. Layanan ini juga
melacak kubah lava dan guguran pada foto dari kamera tetap. Aplikasi Infrasonik (`console/apps/infrasound`) menampilkan
larik. Aplikasi Kamera (`console/apps/cameras`) menampilkan bagian kubah dan guguran. Infrasonik adalah salah satu
sumber bagi katalog dan papan alarm. API-nya adalah `contracts/openapi/infrasound.yaml`.

## Masukan dan keluaran

- **Cuplikan:** kanal setiap larik melalui FDSN dataselect, dan posisi elemen dari metadata station FDSN, dibaca sebagai
  `service:infrasound`. Dengan `INFRASOUND_SOURCE=simulation`, layanan ini menyimulasikan larik yang dikonfigurasi:
  letusan dan hembusan gas dari lubang letusan, serta sesekali sinyal koheren dari tempat lain. Deteksi hasil simulasi
  ditandai sebagai simulasi.
- **Foto:** aliran gambar platform melalui API data.
- **Registri:** lubang letusan berada di posisi gunung api kecuali pengaturan menempatkannya di titik lain.
- **Layanan peristiwa:** daftar gunung api (pengaturan gunung api), peristiwa seismik untuk dikaitkan dengan guguran,
  dan jumlah guguran seismik yang ditampilkan di samping jumlah dari kamera.
- **Postgres** (`INFRASOUND_DATABASE_URL`): `array_settings`, `windows`, `detections`, `cursors`, `cameras`, `profiles`,
  dan `camera_detections`. Jendela dihapus setelah `INFRASOUND_RETENTION_DAYS` (30). Deteksi dan deret tetap disimpan.
- **Katalog:** letusan masuk ke katalog `main` sebagai peristiwa `AUTO`, otomatis, dan berstatus awal (metode
  `infrasound-array-v1`, tanpa pick). Peristiwa itu dikirim dengan `post_automatic` dari SDK, yang menggabungkannya ke
  peristiwa otomatis dari detektor lain yang bertumpang tindih. Jika analis sudah membuat atau mengonfirmasi peristiwa
  yang bertumpang tindih, peristiwa itu dibiarkan dan deteksi hanya mencatatnya. Lihat [seismic.md](../seismology/seismic.md).
- **Alarm:** layanan alarm menanyakan `GET /v1/alarms` (`ALARMS_INFRASOUND_URL`).

## Pengolahan larik

Setiap larik diolah dari kursornya sampai waktu nyata dikurangi `lag_s` (120 s), dalam jendela bergeser `window_s` (30
s) setiap `step_s` (10 s), dengan filter lolos pita `band_hz` (0,5–5 Hz). Di setiap jendela, layanan mengorelasikan
silang setiap pasangan elemen untuk memperoleh selisih waktunya. Vektor kelambatan (slowness) kemudian dicocokkan dengan
kuadrat terkecil, mengikuti cara PMCC. Hasilnya adalah back-azimuth, kecepatan semu, rata-rata korelasi pasangan, dan
residu selisih waktu.

Sebuah jendela dihitung jika semua syarat ini terpenuhi:
- korelasinya sekurangnya `min_correlation` (0,6);
- kecepatannya berada dalam `velocity_m_s` (280–450 m/s);
- back-azimuth-nya berada dalam `baz_tolerance_deg` (10°) dari arah lubang letusan;
- residunya di bawah `max_residual_s`.

Jendela berurutan yang memenuhi syarat membentuk satu kedatangan:
- **Letusan** berlangsung singkat (paling lama `explosion_max_s`, 30 s) dan memiliki tekanan tereduksi sekurangnya
  `explosion_min_reduced_pa` (1 Pa).
- **Hembusan gas** berlangsung terus-menerus (sekurangnya `degassing_min_s`, 120 s).

Tekanan direduksi ke jarak 1 km dari lubang letusan dengan penyebaran sferis, sehingga larik pada jarak yang berbeda
dapat dibandingkan. Jika larik menyebut sebuah kanal seismik, setiap deteksi juga memuat rasio akustik-seismiknya.

## Alarm

Untuk setiap gunung api, alarm berlaku selama ada letusan yang terdeteksi dalam `window_min` menit terakhir (30) dengan
tekanan tereduksi sekurangnya `watch_reduced_pa` (5 Pa). Alarm itu menjadi warning pada `warning_reduced_pa` (50 Pa).
Layanan alarm memunculkan watch sebagai alarm sedang dan warning sebagai alarm tinggi (lihat [alarms.md](../duty/alarms.md)).

## Kubah dan guguran

Foto baru dari setiap kamera yang dikonfigurasi diproses setiap `INFRASOUND_CAMERAS_EVERY` detik (60):
- **Guguran:** perubahan antara dua bingkai berurutan di dalam sebuah wilayah, setelah perubahan kecerahan keseluruhan
  dihilangkan, dan hanya dipertahankan jika menggumpal.
- **Sinar api:** piksel di atas suatu tingkat pijar di dalam sebuah wilayah. Pijar adalah kecerahan pada kamera termal,
  dan rasio merah terhadap biru pada kamera cahaya tampak.
- **Profil kubah:** setiap `profile_every_min`, di sepanjang garis kaki kubah yang digambar pengguna. Langit dan batuan
  dipisahkan dengan ambang Otsu. Skala piksel berasal dari `distance_m` dan `hfov_deg`. Volumenya dihitung sebagai benda
  putar, sehingga yang bermakna adalah perubahannya, bukan nilainya.

Deteksi guguran dikaitkan dengan peristiwa seismik terdekat dalam `link_window_s` kamera itu.

## Pengaturan

- **Larik:** satu dokumen berversi per gunung api (jenis `infrasound.arrays`, cakupan: id gunung api) di
  `array_settings`. Isinya `vent`, `arrays` (id, nama, kanal, elemen menurut `NET.STA` dengan koordinat opsional, dan
  kanal `seismic` opsional), `processing`, `detection`, dan `alarm`. Anda menyuntingnya di halaman Pengaturan aplikasi
  Infrasonik melalui `/v1/settings`, yang mendukung versi, 409 pada penulisan terhadap versi usang, pengembalian ke
  versi sebelumnya, serta ekspor/impor. Lihat [../architecture/settings.md](../architecture/settings.md).
- **Kamera:** per kamera (`PUT /v1/cameras/{sid}`): `volcano`, `kind` (cahaya tampak atau termal), `baseline`, `sky`,
  `distance_m`, `hfov_deg`, `rois`, `levels` (`change`, `min_changed`, `glow`, `min_hot_px`), `profile_every_min`, dan
  `link_window_s`. Anda menyuntingnya di aplikasi Kamera.
- **Isi awal:** `INFRASOUND_SEED` adalah hasil ekspor larik dan `cameras`, ditulis pada start pertama jika belum ada
  (secara lokal `deploy/local/config/infrasound.json`). `app.py seed` melakukan hal yang sama tanpa menjalankan layanan.

Variabel lingkungan lainnya didaftar di bagian awal `services/infrasound/infrasound/cli.py`: `INFRASOUND_ADDR`,
`INFRASOUND_STORE=memory`, `INFRASOUND_MIGRATE`, `INFRASOUND_IAM_URL`, `INFRASOUND_EVERY` (30 s di antara putaran
pengolahan larik), `KALDERA_TOKEN` dan alamat platform `KALDERA_*_URL`, `LEADER_LEASE`, dan `POD_NAME`. Hanya pemimpin
yang melakukan pengolahan.

## Izin

Semuanya ada di bagian `infrasound.*` dalam `contracts/authz/permissions.yaml`, seluruhnya pada platform (lihat
[../architecture/auth.md](../architecture/auth.md)):
- `infrasound.arrays.read` (pembaca): larik, jendela, deteksi, dan alarm;
- `infrasound.dome.read` (pembaca): kamera, profil, deteksi kamera, dan jumlahnya;
- `infrasound.cameras.update` (peninjau): pengaturan kamera;
- `infrasound.settings.read` dan `infrasound.settings.update` (pembaca dan peninjau): dokumen larik.

Aplikasi Infrasonik mendeklarasikan izin larik dan pengaturan. Aplikasi Kamera mendeklarasikan `infrasound.dome.read`
dan `infrasound.cameras.update`. `service:infrasound` adalah pembaca pada platform dan analis di `main`, sehingga dapat
mengirim peristiwa.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` menjalankannya di :8126 jika `SCI_PYTHON` memiliki PIL dan psycopg.
  Layanan berjalan dengan `INFRASOUND_SOURCE=simulation` dan foto dari simulator kamera, dengan isi awal dari
  `deploy/local/config/infrasound.json`.
- **Pengujian:** `cd services/infrasound && pytest -q tests` (`make python-check` juga menjalankan ruff dan mypy).
  Pengujiannya memakai larik sintetis (`tests/synth.py`). `test_store_pg.py` memerlukan `TEST_POSTGRES_URL`. Lihat
  [../getting-started/testing.md](../getting-started/testing.md).
- **Ujung ke ujung:** `make e2e-infrasound` (`scripts/e2e/infrasound.sh`) berjalan terhadap demo. Cakupannya adalah
  izin, pengaturan berversi, deret PMCC, letusan yang dilaporkan ke katalog, sumber infrasonik di papan alarm, serta
  profil kubah dan jumlah guguran. Perubahan pengaturan yang dibuatnya dikembalikan lagi.
- **Di kluster:** `deploy/k8s/base/infrasound`.
