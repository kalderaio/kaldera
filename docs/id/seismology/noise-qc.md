<!-- Translated from ../../seismology/noise-qc.md version aaa8b820f1f7 -->

# Mutu aliran dan derau

Layanan qc (`platform/cmd/qc`, `platform/internal/qc`, port 8098) mengukur setiap aliran bentuk gelombang menit demi
menit, memunculkan tanda mutu, membaca kondisi stasiun dari teks status digitizer, dan menghitung PSD derau kanal
seismik. Aplikasi Kesehatan aliran (`console/apps/stream-health`) menampilkan tanda-tandanya dan memuat penyetelan QC.
Aplikasi Stasiun (`console/apps/stations`) menampilkan kondisi stasiun dan PSD derau. API-nya adalah
`contracts/openapi/qc.yaml`.

## Masukan dan keluaran

- **Masukan:** setiap replika membaca seluruh `waveform.mseed.v1`: semua partisi, tanpa consumer group. Waktu Kafka
  sebuah pesan dihitung sebagai waktu tiba rekamannya.
- **Keluaran:** tiga tabel ClickHouse, ditulis hanya oleh pemimpin (`LEADER_LEASE`): `qc_minute` (satu baris per aliran
  dan menit), `qc_soh` (bacaan kondisi stasiun), dan `qc_psd` (segmen PSD derau). Masing-masing disimpan selama 400
  hari.
- **Postgres** (`QC_DATABASE_URL`): `qc_settings` (penyetelan) dan `qc_psd_backfill` (tugas pengisian susulan).
- **Pembaca:** layanan kesehatan (`HEALTH_QC_URL`) dan kembaran digital (`TWIN_QC_URL`) membaca tanda mutu dan kondisi
  stasiun. Insiden kesehatan diteruskan ke papan alarm (lihat [alarms.md](../duty/alarms.md)).

## Menit dan tanda mutu

Untuk setiap aliran dan menit UTC, QC menyimpan jumlah cuplikan yang diterima terhadap yang diharapkan, celah, min,
maks, rata-rata, RMS, cuplikan terpotong (pada 99,5 % skala penuh 24 bit, atau pada batas lebih rendah yang memotong rata tiga
puncak atau lebih), kedataran sinyal, dan histogram latensi dari
cuplikan terakhir setiap rekaman sampai rekaman itu tiba. Sebuah menit menjadi final `grace` setelah menit itu berakhir
(bawaan 2 menit). Rekaman yang datang kemudian tetap masuk arsip tetapi tidak masuk hitungan menit itu, sehingga QC
mengukur kelengkapan waktu nyata. Setiap 10 detik layanan menutup menit yang sudah selesai dan memperbarui tanda mutu.

- **Gangguan:** `flatline`, `clipping`, `dead` (RMS di bawah `dead_factor` kali baseline selama `dead_minutes`),
  `gps-unlocked` (lebih lama dari `gps.unlocked_after`).
- **Peringatan:** `incomplete` (ketersediaan di bawah `incomplete_below`), `latency` (p95 di atas `latency_warn_s`).
- **Informasi:** `noise-high` (RMS di atas `high_factor` kali baseline). Amplitudo tinggi tidak pernah dianggap
  gangguan. Di gunung api, itu biasanya justru sinyalnya.

Baseline adalah median RMS dari menit-menit normal terakhir aliran itu, sehingga setiap sensor dinilai terhadap dirinya
sendiri. Saat start, layanan memuat 7 hari `qc_minute` sebagai isi awal baseline. Aliran yang lebih lambat dari
`min_rate_hz` (produk turunan seperti RSAM) dilewati.

`GET /v1/qc/report` memberikan angka penerimaan per aliran untuk suatu periode: porsi waktu nyata, kelengkapan dalam
satu jam (dari indeks arsip object store, jika ada), dan latensi p95/p99. Targetnya adalah kelengkapan 99,95 %, p95
paling lama 5 s, dan p99 paling lama 15 s.

## Kondisi stasiun

QC membaca tegangan baterai, suhu, dan posisi massa per stasiun dari teks status di aliran LOG. Ekspresi reguler dalam
penyetelan (`soh.*_re`) mengambil angka-angkanya, dan hal yang sama berlaku untuk kunci GPS (`gps.locked_re`,
`gps.unlocked_re`). Batas bawaannya adalah peringatan baterai di bawah 12,0 V dan gangguan di bawah 11,5 V, suhu di luar
−5 sampai 55 °C, posisi massa di atas 50 %, dan bacaan dianggap basi setelah 15 menit. `GET /v1/qc/streams` memuat `soh`
per stasiun. `GET /v1/qc/soh` mengembalikan bacaan satu stasiun menurut waktu.

## PSD derau

`platform/internal/ppsd` menghitung PSD probabilistik (McNamara dan Buland) dengan cara yang sama seperti PPSD di ObsPy:
1. Satu segmen adalah satu jam dari sebuah kanal, dan segmen baru dimulai setiap setengah jam.
2. PSD-nya adalah rata-rata spektrum FFT yang diberi taper (Welch, jendela bertumpang tindih tiga perempat). PSD
   dikoreksi dengan respons dari registri menjadi percepatan tanah dan dirata-ratakan selebar satu oktaf penuh pada
   setiap seperdelapan oktaf. Satuannya dB relatif terhadap 1 (m/s²)²/Hz.
3. Sebuah segmen dipertahankan jika mencakup sekurangnya `noise.min_coverage` dari jendela dalam jam itu (0,75).
4. PPSD untuk suatu periode adalah histogram segmen-segmennya dalam kelas 1 dB, dibaca terhadap NLNM dan NHNM dari
   Peterson.

Setiap replika menghitung PSD dari rekaman yang memang sudah dibacanya. Pemimpin menyimpannya di `qc_psd`. Tanda mutu
membaca median segmen dari `noise.flag_hours` (6) jam terakhir:
- `psd-dead` jika mediannya di bawah NLNM pada `dead_below_nlnm_pct` periode;
- `psd-noisy` jika mediannya di atas NHNM pada `noisy_above_nhnm_pct` periode.

Tingkat derau per pita dilaporkan untuk `noise.bands`: bawaannya derau aktivitas manusia (0,1–1 s), serta mikroseisme
sekunder (2–8 s) dan primer (10–20 s).

Endpoint: `GET /v1/qc/noise` memberikan median setiap kanal terhadap kedua model. `GET /v1/qc/noise/ppsd` memberikan
histogram, persentil, pola menurut jam dalam sehari, dan deret per pita untuk satu kanal.

**Pengisian susulan.** Operator dapat menghitung segmen yang hilang pada hari-hari lampau dari arsip. QC membacanya
melalui FDSN dataselect sebagai `service:qc` (`QC_FDSNWS_URL`, `QC_SERVICE_TOKEN_FILE`; tanpa keduanya tidak ada
pengisian susulan). Hanya pemimpin yang menjalankannya, satu potongan kanal setiap kali. Setengah jam yang sudah
tersimpan dilewati, kursornya disimpan di `qc_psd_backfill`, dan pemimpin baru melanjutkannya. Paling banyak satu tugas
berada dalam antrean atau berjalan.

## Di konsol

- **Kesehatan aliran:** tanda mutu per aliran dan halaman Penyetelan mutu (`qc-tuning`). Halaman penyetelan itu juga
  memuat penyetelan derau dan pengisian susulan.
- **Stasiun → Derau stasiun:** median PSD setiap kanal terhadap kedua model. Tab Derau di halaman stasiun menampilkan
  PPSD, grafik menurut jam dalam sehari, dan tingkat derau per pita.
- **Stasiun** dan **Kembaran digital** juga menampilkan kondisi stasiun (lihat [twin.md](../analysis/twin.md)).

## Pengaturan

Penyetelannya adalah satu dokumen pengaturan (jenis `qc.tuning`, cakupan `default`) di `qc_settings`. Dokumen ini dibaca
ulang setiap `SETTINGS_INTERVAL` (5s) dan diterapkan tanpa mulai ulang. Isinya adalah ambang-ambang di atas, pola serta
batas GPS dan kondisi stasiun, dan blok derau. Pada start pertama, `QC_SEED` (`deploy/local/config/qc.json`) menjadi isi
awalnya. Tanpa `QC_DATABASE_URL`, penyetelan disimpan di `QC_SETTINGS_FILE` (hanya untuk pengembangan). Lihat
[../architecture/settings.md](../architecture/settings.md).

Variabel lingkungan lainnya didaftar di bagian awal `platform/cmd/qc/main.go`: `QC_ADDR`, `KAFKA_BROKERS`, koneksi
ClickHouse, `CLICKHOUSE_MIGRATE`, `QC_MIGRATE`, `INVENTORY_REGISTRY_URL` dan `INVENTORY_REGISTRY_TOKEN` (wajib: laju
cuplik yang diharapkan dan respons instrumen), pengaturan autentikasi dan OpenFGA, `QC_BACKFILL_MAX_DAYS` (30), dan
`QC_BACKFILL_PAUSE` (500ms). `qc migrate up|status|check` menerapkan atau memeriksa migrasi Postgres.

## Izin

Semuanya ada di bagian `qc.*` dalam `contracts/authz/permissions.yaml` (lihat
[../architecture/auth.md](../architecture/auth.md)):
- `qc.streams.read` (pembaca aliran): aliran, menit, dan derau;
- `qc.stations.read` (pembaca stasiun): kondisi stasiun;
- `qc.reports.read` (pembaca platform): laporan;
- `qc.settings.read` dan `qc.settings.update` (pembaca dan operator platform): penyetelan dan daftar pengisian susulan;
- `qc.noise.backfill` (operator): memulai dan membatalkan pengisian susulan.

Daftar disaring sehingga hanya memuat aliran dan stasiun yang boleh dibaca pemanggil. Aplikasi Kesehatan aliran
mendeklarasikan izin pengaturan dan pengisian susulan. Aplikasi Stasiun mendeklarasikan `qc.streams.read` dan
`qc.stations.read`.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` menjalankan qc di :8098 dengan Postgres dan token `service:qc` untuk
  pengisian susulan. `scripts/local/seed-soh-history.py` menulis contoh kondisi stasiun selama 14 hari ke `qc_soh`,
  sehingga kembaran digital memiliki riwayat sebagai dasar prakiraan.
- **Pengujian:** `make test` (atau `go test ./internal/qc/ ./internal/ppsd/ ./cmd/qc/` di `platform`). Di
  `internal/ppsd`, `obspy_test.go` memeriksa bahwa median PSD kanal sintetis cocok dengan PPSD ObsPy dalam 1 dB
  (acuannya dibuat oleh `testdata/ppsd_ref.py`). Lihat [../getting-started/testing.md](../getting-started/testing.md).
- **Di kluster:** `deploy/k8s/base/qc`. Sebuah Job migrasi berjalan lebih dulu.
