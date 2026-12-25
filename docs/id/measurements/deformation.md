<!-- Translated from ../../measurements/deformation.md version 22e3371a0749 -->

# Deformasi

Aplikasi Deformasi menjawab apakah sebuah gunung api sedang mengembang, mengempis, atau stabil, berdasarkan jaringan
geodetiknya: posisi GNSS harian; kecepatan, pencocokan lintasan, dan baseline yang dihitung darinya; tilt; panjang jalur
EDM; anotasi peristiwa yang dipatuhi setiap pencocokan; dan model sumber Mogi. Aplikasi konsolnya adalah
`console/apps/deformation`. Layanannya adalah `services/deformation` (Python: NumPy, SciPy, psycopg; PRIDE PPP-AR
sebagai program eksternal). Kontraknya adalah `contracts/openapi/deformation.yaml`. Layanan ini mendengarkan di :8113,
dan konsol mengaksesnya di `/api/deformation/`.

```
 GNSS receivers ─ hourly RINEX ─▶ data API segments ──┐
 tiltmeters ───── 1 Hz tilt-x/-y, temperature ────────┤          ┌─▶ solutions, tilt_daily, edm_measurements
 registry ─────── positions, manual EDM readings ─────┼─▶ daily  │   events, models, audit       (Postgres)
 product mirror ─ orbits, clocks, OSB, ERP, tables ───┘   jobs ──┘
                                                                  └─▶ derived products on read, cached per data
                                                                      version ─▶ HTTP API ─▶ console
```

## Pipeline GNSS harian

Satu putaran berjalan saat layanan dimulai dan setiap `DEFORMATION_PIPELINE_EVERY` detik (15 menit) di satu replika
(advisory lock Postgres). Untuk setiap stasiun, putaran ini melihat ke belakang sejauh `DEFORMATION_BACKFILL_DAYS` (30)
hari dan menghitung solusi setiap hari UTC sebelum hari ini yang belum memilikinya. Putaran ini juga mengolah ulang
setiap hari yang masih memakai produk rapid setelah hari itu berumur lebih dari 13 hari.

1. **RINEX.** Aliran segmen stasiun (`segments` di berkas jaringan, misalnya `FDSN:XX_ST01_GN_R_Y_X`) berisi berkas
   RINEX 3 per jam. Berkas-berkas hari itu dibaca melalui API data sebagai `service:deformation` dan digabungkan menjadi
   satu berkas 24 jam: header pertama yang dapat dibaca, epok dalam urutan waktu, epok ganda dan epok di luar hari itu
   dibuang, berkas dengan jenis pengamatan lain tidak disertakan. Berkas polos, gzip, dan Hatanaka dapat dibaca.
2. **Produk.** Dari mirror: produk final (pusat kombinasi Wuhan `WCC0OPSFIN`, sekitar dua minggu setelah harinya) bila
   ada, jika tidak, produk rapid (Universitas Wuhan `WUM0MGXRAP`, satu atau dua hari setelahnya). Isinya orbit
   multi-GNSS, jam satelit integer-recovery, bias kode dan fase khusus observabel (OSB), parameter
   rotasi Bumi, dan attitude, dalam IGS20, bersama navigasi broadcast gabungan hari itu serta tabel detik kabisat dan
   tabel satelit PRIDE yang terkini. (`WUM0MGXFIN` membawa bias fase pseudo-absolut yang tidak difiksasi oleh PRIDE:
   pada pengujian dengan satu hari nyata, 34 % terfiksasi dan RMS fase 45 mm, dibandingkan 97 % dan 13,5 mm dengan
   set rapid.)
3. **PRIDE PPP-AR.** `pdp3` dalam mode statis untuk sesi 24 jam (30 s, GPS, Galileo, dan BeiDou, ambiguitas
   difiksasi), secara luring, di direktori kerja baru yang berisi produk hari itu dan direktori tabelnya sendiri. Berkas
   posisi yang tidak ada berarti kegagalan (pdp3 tetap keluar dengan kode 0 dalam keadaan itu), dan dilaporkan dengan
   bagian akhir keluarannya.
4. **Hasil.** Posisi ECEF dan kovariansnya (σ0² × kofaktor) diubah menjadi timur, utara, dan vertikal dalam mm terhadap
   koordinat referensi stasiun (solusi pertamanya, disimpan di `station_reference`), dengan sigma dari kovarians yang
   sudah dirotasi. Setiap hari menyimpan tingkat produk, laju fiksasi (ambiguitas narrow-lane yang terfiksasi dibagi
   semua ambiguitas), RMS residu fase, satelit dan epok yang dipakai, versi mesin pengolah, label dan sumber produk, dan
   ANTEX yang diterapkan.
5. **Final menggantikan rapid.** Solusi final menggantikan solusi rapid; solusi rapid tidak pernah menggantikan solusi
   final. Hari dengan produk rapid yang belum mendapat produk final setelah 60 hari tetap memakai solusi rapidnya.
6. **Kegagalan** (tidak ada RINEX, produk belum tersedia, PRIDE gagal) dicatat per stasiun dan hari di `gnss_jobs` dan
   dicoba ulang dengan jeda yang makin panjang (2 jam, berlipat dua hingga satu hari), sehingga hari yang hilang tidak
   menghabiskan satu eksekusi PRIDE di setiap putaran.

### Simulasi

Demo tidak memiliki data GNSS nyata (berkas RINEX-nya hanya berisi header), sehingga berjalan dengan
`DEFORMATION_SOURCE=simulation` (atau `source` per stasiun di berkas jaringan): solusi harian sintetis yang
deterministik, dengan fisika dari pratinjau aplikasi yang lama. Isinya: sumber Mogi 2,6 km di bawah puncak yang
mengempis perlahan, diam, lalu mengembang selama sekitar 140 hari; gerak lempeng dengan derau common-mode; suku musiman;
derau putih dan pencilan; celah; gempa regional dan penggantian antena (dengan anotasi yang menjelaskannya); solusi
rapid untuk 13 hari terakhir, yang kemudian diolah ulang menjadi solusi final. Tiltmeter mendapat rata-rata harian
sintetis dengan pengaruh suhu, dan jalur EDM mendapat kampanyenya. Riwayat ini ditambatkan pada hari pertama layanan
berjalan (disimpan di basis data), sehingga tidak bergeser. Setiap solusi simulasi menyatakannya: `processing.engine`
bernilai `simulation` dan `processing.simulated` bernilai true, dan aplikasi menampilkannya.

## Tilt

Satu putaran mengambil rata-rata harian kanal X dan Y setiap tiltmeter (dan kanal suhu, bila berkas jaringan
menyebutkannya) dari ekspor CSV API data, untuk hari yang memiliki sedikitnya separuh cuplikannya (rata-rata hari yang
tidak lengkap menjadi bias akibat siklus suhu harian). Dari rata-rata harian itu layanan:

- mencocokkan koefisien suhu pada seluruh rekaman, setelah median berjalan 31 hari dikeluarkan dari tilt dan suhu
  (sehingga deformasi lambat tidak bocor ke dalamnya), lalu menghilangkan pengaruh suhu itu;
- menghilangkan offset instrumen: level minggu pertama, dan lompatan pada setiap peristiwa offset di stasiun;
- menguraikan komponen timur dan utara dari azimut sumbu X, serta komponen radial (positif bila miring turun menjauhi
  puncak) dan tangensial;
- mencocokkan laju radial sepanjang jendela.

`app.py tilt-day --station ST01 --day 2026-12-03` mencetak rata-rata satu hari dari API data tanpa menyimpannya.

## EDM

Jalur adalah konfigurasi: sebuah titik ikat (lokasi di registri, biasanya pos pengamatan) dan sebuah reflektor.
Pencatatan memeriksa aturan dalam kontrak (selisih paling besar 0,5 m dari panjang terakhir, satu per menit, tidak di
masa depan). Pembacaan lapangan yang dicatat di registri sebagai pengamatan manual (dari lokasi titik ikat jalur ke
lokasi reflektornya, dengan parameter yang cocok dengan `edm`, `slope distance`, atau `jarak`, dalam `m`) diambil pada
setiap putaran sebagai pengukuran dengan `source: registry`; pengukuran yang dihapus tetap terhapus.

## Produk turunan

Dihitung saat dibaca dan disimpan dalam cache per versi data: setiap perubahan pada solusi, tilt, pengukuran, peristiwa,
atau model menaikkan versi dalam transaksi yang sama, sehingga semua produk turunan berubah sekaligus di semua replika.

- **Referensi.** Kode stasiun menghasilkan selisih posisi harian kedua stasiun pada hari yang sama-sama ada dan
  menggabungkan sigmanya; `IGS20` mengembalikan kerangka global.
- **Pencilan.** Lebih dari lima MAD terskala dari median berjalan ±7 hari pada komponen mana pun. Pencilan tetap ada di
  deret dengan tanda, dan tidak dipakai dalam pencocokan mana pun.
- **Lintasan.** Kuadrat terkecil berbobot per komponen: offset, laju, suku tahunan dan setengah tahunan (hanya untuk 0,9
  tahun atau lebih), dan fungsi tangga Heaviside pada setiap peristiwa offset yang menyangkut stasiun atau stasiun
  referensi dan memiliki data di kedua sisinya. Sigma sebuah laju adalah sigma formal yang dikalikan √χ²ᵣ (bila di atas
  1) dan 3 untuk derau berwarna. Penghilangan mengeluarkan bagian yang dipilih dengan mempertahankan level epok pertama.
- **Kecepatan** memerlukan rentang 30 hari dan 18 epok; komponen radial dan tangensial dihitung terhadap puncak.
- **Baseline** memakai posisi dalam kerangka global (koordinat referensi stasiun bila dihitung dengan PRIDE, jika tidak,
  posisi di berkas jaringan), sigma yang diproyeksikan ke baseline, dan pencocokan tanpa suku musiman dengan offset pada
  peristiwa di salah satu stasiunnya.
- **Ringkasan.** Rata-rata berbobot varians terbalik dari kecepatan radial stasiun pemantauan; mengembang bila di atas
  dua kali sigmanya dan 3 mm/tahun, mengempis bila di bawah negatif keduanya, tidak diketahui bila kurang dari tiga
  stasiun; hal yang sama untuk jendela sebelumnya; pengangkatan, baseline, tilt, dan jalur EDM yang tercepat; kebaruan
  data stasiun; dan apa yang berubah.
- **Model Mogi.** Grid 49 × 49 × 31 meliputi ±6 km dan rentang kedalaman, dengan perubahan volume dihitung melalui
  kuadrat terkecil berbobot di setiap simpul (tervektorisasi), lalu grid yang lebih halus di sekitar simpul terbaik,
  kemudian kuadrat terkecil nonlinier berbatas (SciPy); sigma berasal dari kovarians Jacobian yang dikalikan χ²ᵣ. Hasil
  model disimpan utuh; hanya judul dan catatannya yang dapat berubah.

## Siapa boleh melakukan apa

Setiap rute memeriksa izinnya dari tabel izin (`deformation.*`) pada platform. Layanan tidak memegang kunci
penandatangan: layanan bertanya kepada IAM (`GET /v1/me/permissions`) dengan token pemanggil sendiri, sehingga IAM yang
memverifikasi token, mempersempit token aplikasi ke izin yang dideklarasikan aplikasi itu, dan bertanya kepada OpenFGA.
Jawabannya disimpan dalam cache selama 10 detik per token dan izin. Tanpa token, atau dengan token yang ditolak IAM,
jawabannya 401; penolakan izin adalah 403; IAM yang tidak menjawab adalah 503 (gagal tertutup), dan pemeriksaan kesiapan
melaporkannya. Pemanggil yang dicatat di `created_by` dan `recorded_by` adalah orang pemilik token. Setiap perubahan
menulis rekaman audit dengan nama lengkap sumber dayanya.

Layanan membaca sebagai principal-nya sendiri, `service:deformation`, yang merupakan pembaca dan pembaca lokasi tepat
pada platform (posisi stasiun berasal dari registri, dan tanpa peran itu lokasi yang dibatasi akan disamarkan). Yang
dibaca adalah registri (posisi, pembacaan manual) dan API data (segmen, kanal tilt). Secara lokal tokennya ada di
`deploy/local/config/tokens.json`; di kluster tokennya adalah token layanan IAM di OpenBao
(`platform/deformation-service-token`). Pemberian aksesnya standar di setiap lingkungan: `iam authz bootstrap`
menulisnya bersama model (di kluster, oleh Job `openfga-bootstrap`).

## Penyimpanan

PostgreSQL, seperti layanan stateful lainnya di platform: basis data `deformation`, dengan migrasi di
`services/deformation/deformation/migrations` yang mengikuti aturan platform (bernomor, memiliki checksum, hanya maju,
satu pelaku migrasi di bawah advisory lock, masing-masing satu transaksi dengan batas waktu lock dan pernyataan, lint).
`app.py migrate` menerapkannya; di kluster, Job `deformation-migrate` berjalan lebih dahulu dan Deployment memeriksanya
(`DEFORMATION_MIGRATE=check`).

## PRIDE PPP-AR

PRIDE PPP-AR 3.2.13 (Universitas Wuhan, GPL-3.0), dikunci pada commit `12352d9821aaf307f74dc131a2f2b62eeb9b4754` dengan
pemeriksaan SHA-256 tarball-nya. Program ini berjalan sebagai program terpisah; lisensi dan rujukan sumbernya ada di
dalam image, di `/usr/share/licenses/pride-pppar/`.

- **Image:** `deploy/images/deformation.Dockerfile` membangunnya pada tahap pertama (gfortran) ke
  `/opt/pride/{bin,table}` dan mengisi `DEFORMATION_PRIDE_BIN` serta `DEFORMATION_PRIDE_TABLES`. `PRIDE_MIRROR`
  membangun dari salinan lokal tarball.
- **Secara lokal:** `scripts/tools/build-pride.sh` membangun versi terkunci yang sama ke `bin/pride-pppar` (macOS:
  `brew install gcc`). `scripts/tools/pride-sample.sh` mengambil satu hari nyata (stasiun IGS JOG2, 2026-10-14) beserta
  produknya ke `.state/pride-sample/`; pengujian dengan hari nyata kemudian menjalankan PRIDE pada data itu:

  ```sh
  DEFORMATION_PRIDE_BIN=$PWD/bin/pride-pppar/bin DEFORMATION_PRIDE_TABLES=$PWD/bin/pride-pppar/table \
    DEFORMATION_PRIDE_SAMPLE=$PWD/.state/pride-sample "$SCI_PYTHON" -m pytest services/deformation/tests/test_pride.py -k real
  ```

  Dengan produk rapid, 96,8 % ambiguitas terfiksasi dengan RMS fase 13,5 mm, dari 87 satelit dan 2880 epok, dalam
  sekitar 2,5 menit.
- **ANTEX:** produk jam satelit menyebutkan ANTEX yang dipakai saat membuatnya; layanan menautkan berkas itu dari
  `DEFORMATION_ANTEX_DIR`, atau ANTEX IGS dengan nomor terdekat bila versi yang tepat itu tidak pernah diterbitkan.

## Mirror produk

Layanan hanya membaca produk dari `DEFORMATION_PRODUCTS_URL` (`file://` pada sebuah volume, atau http(s)/ftp), dengan
`DEFORMATION_PRODUCTS_FINAL_URL` bila produk final disajikan dari tempat lain, dan menyimpannya dalam cache tanpa
kompresi di `DEFORMATION_PRODUCTS_CACHE`. Mirror mempertahankan path relatif arsip asalnya:

| Jenis | Path |
|---|---|
| Produk rapid | `whu/phasebias/{yyyy}/orbit/WUM0MGXRAP_{yyyy}{ddd}0000_01D_05M_ORB.SP3.gz`, `…_01D_01D_ERP.ERP.gz`, `…_01D_30S_ATT.OBX.gz`; `…/clock/…_01D_30S_CLK.CLK.gz`; `…/bias/…_01D_01D_OSB.BIA.gz` |
| Produk final | `wcc/{gpsweek}/WCC0OPSFIN_{yyyy}{ddd}0000_…` dengan lima akhiran yang sama |
| Navigasi | `gps/data/daily/{yyyy}/{ddd}/{yy}p/BRDC00IGS_R_{yyyy}{ddd}0000_01D_MN.rnx.gz` |
| Tabel | `whu/phasebias/table/leap.sec`, `whu/phasebias/table/sat_parameters` (salinan terkini; wajib untuk hari-hari terakhir) |
| ANTEX | `antex/igs20.atx` |

`app.py mirror --days 30` mengisi direktori mirror (`DEFORMATION_MIRROR_DIR`) dari arsip asal
(`DEFORMATION_UPSTREAM_RAPID_URL`, bawaan `ftp://igs.gnsswhu.cn/pub`; `DEFORMATION_UPSTREAM_FINAL_URL`, bawaan
`ftps://bdspride.com`; `DEFORMATION_UPSTREAM_ANTEX_URL`, bawaan `https://files.igs.org/pub/station/general`). Perintah
ini mempertahankan berkas yang sudah ada (produk tidak pernah berubah setelah diterbitkan) dan menyegarkan tabelnya. Di
kluster, CronJob `deformation-products` menjalankannya setiap empat jam ke volume `deformation-products`, yang dipasang
layanan sebagai hanya-baca; ini satu-satunya beban kerja yang memiliki akses keluar ke internet (FTP dengan port pasif,
FTPS, HTTPS). Observatorium tanpa internet menyinkronkan path yang sama ke volume itu dengan cara lain.

Dua hal perlu diperhatikan. Server FTP Wuhan lambat (beberapa KB/s per koneksi), sehingga sinkronisasi pertama
memakan waktu lama. Host produk final (`bdspride.com`, FTPS) tidak dapat dijangkau dari pustaka standar Python, dan
sertifikat TLS-nya tidak lolos verifikasi saat fitur ini dibuat: sampai produknya di-mirror dengan cara lain, hari-hari
tetap memakai produk rapid (tetap berupa solusi lengkap, dengan tanda `rapid`).

## Konfigurasi

Jaringan setiap gunung api adalah dokumen pengaturan di basis data layanan (cakupan: id gunung api), yang diubah melalui
`/v1/settings` (`deformation.settings.read`, dan `deformation.settings.update` untuk peninjau), dengan versi,
pengembalian ke versi sebelumnya, dan ekspor/impor; perubahan berlaku dalam hitungan detik. Sebuah dokumen menyebutkan
stasiun referensi, stasiun GNSS (kode, `site_id` registri, peran, penerima, antena, aliran `segments`, `source`
opsional), tiltmeter (stasiun, azimut sumbu X, kanal), dan jalur EDM (titik ikat dan reflektor). Posisi lokasi registri
dan gunung api berasal dari registri; dokumen hanya memberikan `lon`/`lat` untuk hal yang tidak dikenal registri
(stasiun referensi yang jauh, reflektor). Kode stasiun dan id jalur EDM bersifat unik di semua gunung api. Pada saat
pertama kali dimulai, sebuah berkas ekspor mengisi basis data (`DEFORMATION_SEED`; secara lokal
`deploy/local/config/deformation.json`, di kluster ConfigMap `deformation-seed`). API menerima `?volcano=` (bawaan:
gunung api pertama). Semua pengaturan lain adalah variabel lingkungan, yang didaftar di
`services/deformation/deformation/cli.py`.

## Mengoperasikannya

- **Kesehatan.** `/healthz` (proses) dan `/readyz` (basis data dan IAM, 503 saat sedang berhenti). Log berbentuk JSON
  dengan `LOG_FORMAT=json`; setiap permintaan mencatat id, path, status, dan durasinya; setiap putaran mencatat apa yang
  dihitung, diolah ulang, dan gagal, serta alasan untuk setiap hari yang gagal.
- **Mengulang satu hari.** Hapus barisnya dari `solutions` (dan `gnss_jobs`); putaran berikutnya menghitungnya dengan
  produk terbaik. `app.py pipeline` menjalankan satu putaran secara manual.
- **Stasiun baru.** Tambahkan ke berkas jaringan (dengan lokasi registri dan aliran segmennya). Solusi pertamanya
  menetapkan koordinat referensinya.
- **Secara lokal.** `scripts/local/demo.sh up` menjalankannya bila `SCI_PYTHON` memiliki NumPy, SciPy, dan psycopg,
  dengan jaringan simulasi. `make e2e-deformation` memeriksanya melalui proxy konsol dengan proses masuk yang
  sebenarnya.
- **Pengujian.** `services/deformation/tests`: perhitungan ilmiah terhadap jawaban yang sudah diketahui (sumber Mogi
  yang diperoleh kembali dari kecepatan sintetis, laju dan offset sebuah lintasan), setiap endpoint dan aturan melalui
  HTTP sebagai pembaca, analis, dan peninjau, pipeline (rapid lalu final, jeda percobaan ulang, jalur PRIDE dengan
  tiruan, tilt, pembacaan registri, mirror), penyimpanan Postgres dan migrasinya (`TEST_POSTGRES_URL`), serta parser dan
  mesin PRIDE.
