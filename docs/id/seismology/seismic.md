<!-- Translated from ../../seismology/seismic.md version 03db1f11df10 -->

# Rantai seismik: penerimaan data, pemilihan fase, lokasi, magnitudo, klasifikasi

Bentuk gelombang masuk dari gateway dan agen stasiun, diarsipkan dan disajikan melalui SeedLink dan layanan web FDSN,
lalu menjadi masukan bagi aplikasi otomatis di `services/` (detector, mlpicker, locator, magnitude, classifier, rsam,
spectral). Hasilnya masuk ke layanan peristiwa (`platform/cmd/events`, kodenya di `platform/internal/events`, port
8099), yaitu katalog seismik. Analis bekerja di aplikasi Peristiwa seismik (`console/apps/picker`). Kontraknya adalah
`contracts/openapi/events.yaml` dan `contracts/openapi/locator.yaml`; layanan bentuk gelombang memiliki kontraknya
sendiri (`fdsnws.yaml`, `seedlink.yaml`, `wavearchive.yaml`).

```
 Scream! ─▶ gateway ─┐                                  ┌─▶ wavearchive ─▶ archive ─▶ fdsnws (dataselect, station)
 station agent ──────┼─▶ ingest ─▶ Kafka waveform.mseed.v1 ┤
 rsam, spectral ─────┘   (streams:append)                 └─▶ seedlink (ring) ─▶ detector, mlpicker, console live
 detector, mlpicker ─▶ POST /v1/events ─▶ events ─▶ change stream ─▶ locator, magnitude, classifier ─▶ events
```

## Penerimaan data dan bentuk gelombang

- **Gateway** (`edge/cmd/gateway`) membaca server Scream! dan SeedLink 3.1 serta mengunggah rekaman miniSEED 3 ke ingest
  (`POST /v1/waveforms:upload`). Agen stasiun mengirim batch pengamatan (`POST /v1/batches`). `edge/cmd/screamsim`
  adalah server Scream! untuk pengembangan dan pengujian.
  Dua gateway (`kaldera-gateway@a` dan `@b`) membaca server Scream! yang sama sebagai klien hanya-baca, aktif-aktif;
  arsip menyimpan satu salinan setiap rekaman menurut identitasnya `(SID, start time, sample count, CRC)`, yang
  sekaligus menyatukan hasil pengiriman ulang. Gateway menerima blok langsung pada satu koneksi TCP (port 1567, perintah
  `0xf9`) dan mengambil nomor urut yang hilang pada koneksi kedua (`0xff`); blok yang tidak lagi disimpan Scream!
  dihitung sebagai celah yang tidak dapat dipulihkan, tidak pernah dilewati begitu saja. Setiap blok diperiksa (selisih
  pertama dan RIC) atau ditolak dan dihitung, dipetakan ke alirannya, lalu ditulis dengan fsync ke buffer gateway
  sebagai rekaman miniSEED 3; blok dari aliran yang belum dipetakan disimpan di buffer terpisah sampai dipetakan. Port
  Scream! memakai teks polos dan tanpa autentikasi: batasi dengan firewall hanya untuk kedua gateway.
  Pemetaan (aliran setiap sumber ke SID), canary, dan probe tautan ada di registri (`gateways` dalam dokumen jaringan,
  `PUT /v1/gateways/{id}/sources/{source}`) dan disunting di halaman Gateway. Layanan perangkat menyajikannya sebagai
  keadaan yang diinginkan untuk gateway; gateway menanyakannya setiap 10 detik dengan versi sebagai ETag, menerapkan
  versi baru tanpa mulai ulang, menyimpannya di direktori datanya untuk start berikutnya, lalu mengirimkan blok yang
  disimpannya dari aliran yang disebut dalam pemetaan baru. Berkas milik gateway sendiri hanya memuat id-nya, alamat
  sumbernya, dan path lokal. Satu sumber adalah satu server data dengan jenis tertentu (`scream` atau `seedlink`);
  sumber yang disebut registri tetapi tidak ada di berkas dilaporkan sebagai kondisi `DesiredStateApplied`. Sumber
  SeedLink membaca rekaman miniSEED 2.4 berukuran 512 byte dari stasiun-stasiunnya pada satu koneksi dan melanjutkan
  setiap stasiun setelah nomor urut terakhir yang tersimpan; lihat [gateway](../edge/gateway.md).
- **ingest** (`platform/cmd/ingest`, :8081) menulis setiap rekaman ke Kafka `waveform.mseed.v1`, dengan kunci id sumber
  FDSN dan acks=all, atau memasukkannya ke dead letter. Respons 200 berarti rekaman sudah tersimpan permanen; kegagalan
  dijawab dengan 503 dan pengirim tetap menyimpan datanya. Aplikasi menerbitkan deret turunan dengan
  `POST /v1/streams:append`; ingest mengodekannya sebagai miniSEED 3 di jalur yang sama secara deterministik, sehingga
  pengiriman ulang hanya disimpan sekali.
- **wavearchive** (`platform/cmd/wavearchive`, :8087) membaca topik itu ke dalam arsip (`ARCHIVE_BACKEND` sds, atau s3
  dengan indeks ClickHouse). Offset baru di-commit setelah sebuah batch tersimpan permanen.
- **seedlink** (`platform/cmd/seedlink`, :18000, kesehatan di :8089) menyimpan ring dari topik itu (`RING_WINDOW`, 1
  jam) dan menyajikan SeedLink 3 dan 4. Listener biasa diperuntukkan bagi LAN observatorium; listener TLS memerlukan
  token. `GET /v1/live` memasok konsol. Setiap aliran hanya diteruskan maju menurut waktu, sehingga salinan dari gateway
  kedua dan pengisian susulan yang terlambat dibuang (pengisian susulan sampai ke klien melalui arsip). Layanan ini
  membaca setiap partisi mulai `RING_WINDOW` ke belakang, sehingga mulai ulang mengisi kembali ring dan antar-instans
  tidak berbagi state. Listener TLS (18500) memerlukan `AUTH JWT <token>` dan hanya menampilkan stasiun yang boleh
  dibaca token itu. `GET /v1/live?sid=…&backfill=…` (pada `SEEDLINK_HTTP`, :8089) mengirim rekaman yang sama sebagai
  Server-Sent Events yang sudah didekode ke JSON: 1 sampai 48 aliran, pengisian susulan paling lama 10 menit,
  `SEEDLINK_LIVE_MAX` sambungan per instans (200, selebihnya 503), dan klien yang tidak sanggup menerima satu event
  dalam 30 detik diputus. Endpoint ini hanya untuk tampilan: setiap instans menomori ring-nya sendiri, sehingga
  pembacaan tidak dapat dilanjutkan di instans lain.
- **fdsnws** (`platform/cmd/fdsnws`, :8088) menyajikan dataselect dan station dari arsip dan inventaris registri, serta
  meneruskan `/fdsnws/event/1/` ke layanan peristiwa jika `EVENTS_URL` diisi. Arsip menyimpan miniSEED 3, yang belum
  dapat dibaca ObsPy, sehingga secara bawaan dataselect mengembalikan miniSEED 2.4 dalam rekaman 512 byte
  (`format=miniseed3` mengembalikan rekaman yang tersimpan); laju cuplik yang tidak dapat dinyatakan secara tepat oleh
  SEED 2.4 ditolak. Setiap pilihan boleh mencakup 31 hari dan satu respons 512 MB. Aliran yang tidak dapat dibaca token
  tidak disertakan. Ketersediaan FDSN (`/fdsnws/availability/1/query` dan `/extent`) dijawab dari indeks arsip; suatu
  rentang terputus jika jarak antar-rekaman lebih dari 1,5 periode cuplik. `GET /v1/export` mengalirkan cuplikan satu
  aliran sebagai CSV, miniSEED 2.4 atau 3, sehari demi sehari; `GET /v1/streams` dan `GET /v1/series` (kelompok
  min/maks, paling banyak `max_points`) memasok grafik. Untuk grafik konsol, layanan ini juga menyajikan dua endpoint
  biner little-endian (`platform/internal/fdsnws/charts.go`, yang mendokumentasikan formatnya): `GET /v1/waveform`
  (cuplikan mentah yang disambung menjadi segmen tanpa putus, paling banyak 4 000 000 per permintaan) dan
  `GET /v1/envelope` (min dan maks per `bucket_ms`, dengan kelompok yang diselaraskan ke epoch agar petak dapat
  di-cache; `filter` opsional `bp:<lo>:<hi>`, `hp:<f>`, atau `lp:<f>`, Butterworth orde 4, dengan 30 detik dibaca lebih
  awal agar filter stabil). Jendela yang berakhir lebih dari 10 menit lalu dapat di-cache selama sehari.

## Aplikasi otomatis

Semuanya ditulis dalam Python di atas SDK platform (`kaldera.runtime`, `kaldera.lease`). Setiap aplikasi berjalan
sebagai `service:<name>` dengan `KALDERA_TOKEN`, `KALDERA_FDSN_URL`, dan `KALDERA_EVENTS_URL`, membaca ulang pengaturan
gunung api dari `GET /v1/volcanoes` setiap 30 sampai 60 detik, dan memiliki alamat kesehatan dengan `/healthz` dan
`/readyz`. Jika ada beberapa replika, `LEADER_LEASE` dan `POD_NAME` dipakai untuk memilih pemimpin; hanya pemimpin yang
mengirim atau menulis. Aturan lengkapnya ada di docstring setiap paket.

| Layanan | Masukan | Keluaran | Kesehatan (bawaan) |
|---|---|---|---|
| `detector` | SeedLink, kanal vertikal | `POST /v1/events`: AUTO, otomatis, awal (preliminary), pick P (`stalta-v1`) | `DETECTOR_HTTP` :8109 |
| `mlpicker` | SeedLink, tiga komponen | pick P dan S yang digabungkan ke peristiwa yang sama (`phasenet-<weights>-v1`) | `MLPICKER_HTTP` :8101 |
| `locator` | aliran perubahan katalog, metadata stasiun | `PUT /v1/events/{id}/origin`; API uji coba HTTP | `LOCATOR_HTTP` :8102 |
| `magnitude` | aliran perubahan, dataselect | `PUT /v1/events/{id}/measurements` | `MAGNITUDE_HTTP` :8110 |
| `classifier` | aliran perubahan, dataselect | `PUT /v1/events/{id}/classification` | `CLASSIFIER_HTTP` :8106 |
| `rsam` | dataselect, kanal vertikal | `<NET>.<STA>.RS.UXZ`, RSAM 1 menit | `RSAM_HTTP` :8105 |
| `spectral` | dataselect, kanal vertikal | `SS.UX0`–`SS.UXF` (SSAM), `FI.UXZ`, `DS.UXZ` (×1000) | `SPECTRAL_HTTP` :8104 |

**Deteksi.** Detektor menerapkan filter lolos pita pada setiap kanal (1–15 Hz), menjalankan STA/LTA rekursif (1 s / 30
s, aktif pada 3,5, nonaktif pada 1,5), dan menyatakan sebuah peristiwa jika `min_stations` stasiun terpicu dalam 10
detik. Peristiwa yang dimulai dalam `merge_s` (15 s) setelah akhir peristiwa sebelumnya digabungkan dengannya, karena
amplitudo guguran naik turun. Selama swarm gempa, atur `split_ratio` ke 5 (bawaannya 0, yaitu mati), karena jika tidak,
peristiwa yang dimulai di dalam koda peristiwa lain tidak terhitung: lonjakan sekian kali lebih kuat daripada 4 s
sebelumnya memulai peristiwanya sendiri, `min_stations` stasiun harus terpicu dalam 3 s, dan peristiwa seperti itu tidak
digabungkan dengan peristiwa sebelumnya. Matikan lagi jika guguran atau tremor yang dominan, karena keduanya akan
terpotong-potong. Pemilih fase pembelajaran mesin menjalankan PhaseNet (SeisBench, `MLPICKER_WEIGHTS`, bobotnya sudah
tertanam di image) pada jendela 60 detik setiap 20 detik, hanya dengan CPU (`MLPICKER_THREADS`). Yang dipertahankan
adalah pick P dengan probabilitas sekurangnya 0,5 dan S sekurangnya 0,4; pick P di `min_stations` stasiun dalam 10 detik
membentuk sebuah peristiwa, dan S pertama setiap stasiun dalam 30 detik setelah P-nya disertakan. Keduanya mengirim
dengan `post_automatic` dari SDK, sehingga peristiwa otomatis yang bertumpang tindih (jendelanya ±5 s) digabungkan,
bukan digandakan: pick yang memiliki ketidakpastian menggantikan pick STA/LTA, `method` menyebut kedua detektor, dan
peristiwa milik analis tidak pernah disentuh. Peristiwa yang dipisahkan oleh `split_ratio` hanya digabungkan ke peristiwa
yang dimulai dalam 5 s (2 s untuk peristiwa dari detektor sendiri). Keduanya tidak menyimpan state di disk. `--replay START END` menjalankan
salah satunya pada jendela arsip dan mencetak peristiwanya tanpa mengirim.

**Pemberitahuan swarm.** Detektor menyarankan kapan `split_ratio` sebaiknya diubah; detektor tidak pernah mengubahnya sendiri. Yang dihitung
adalah onset mendadak yang tercatat bersama oleh stasiun-stasiun gunung api itu dalam 3 s. Hitungan ini tidak bergantung
pada `split_ratio`; sebuah guguran hampir tidak menambahnya, dan sebuah semburan tremor menambah sekitar satu.

- **Swarm.** Jika `split_ratio` mati, 20 onset bersama dalam satu jam terakhir memunculkan alarm berprioritas rendah yang
  menyarankan nilai 5. Alarm hilang ketika hitungan per jam turun ke 10 atau `split_ratio` dinyalakan.
- **Swarm berakhir.** Jika `split_ratio` menyala, sehari tanpa satu jam pun yang melebihi 10 memunculkan alarm yang
  menyarankan nilai 0.

Keduanya menautkan ke pengaturan gunung api tersebut. Siapa yang diberi tahu, dan bagaimana caranya, mengikuti aturan
alarm. Pemimpin mengirim pemberitahuan ke layanan alarm di `KALDERA_ALARMS_URL`; tanpa alamat itu detektor tidak mengirim
apa pun. Hitungan disimpan di memori, sehingga dimulai lagi ketika detektor dinyalakan ulang. Ambangnya berasal dari satu
swarm ([validasi](validation.md)).

**Lokasi.** Penentu lokasi mengikuti `/v1/events/stream?catalogue=*` dan menentukan lokasi setiap peristiwa yang
memiliki pick di sekurangnya tiga stasiun dan empat fase. Metodenya, masing-masing menulis origin sendiri:
- `nonlinloc-<model>-v<version>`: NonLinLoc dengan model berlapis gunung api tersebut (`location.model`), pencarian
  oct-tree dengan likelihood EDT. Grid waktu tempuh di-cache di `LOCATOR_DATA` menurut hash model, grid, dan stasiun.
  Stasiun ditempatkan pada elevasi sebenarnya. Yang ditulis adalah hiposenter dengan likelihood maksimum, elips
  horizontal 1-sigma dan ketidakpastian kedalaman, residu dan bobot setiap kedatangan, RMS, serta celah azimut. Solusi
  yang berada di dasar atau tepi volume tidak ditulis. Kegagalan tidak dicoba ulang dengan metode lain.
- `grid-l2-homogeneous-v1`: pencarian grid bertingkat dalam ruang-setengah, jika gunung api tidak memiliki model
  berlapis atau `location.method` bernilai `homogeneous`.
- `growclust-<model>-v<version>`: relokasi relatif GrowClust, sebagai batch (`app.py relocate`) atau sebagai proses
  relokasi yang diantrekan dari konsol, untuk peristiwa yang memiliki origin NonLinLoc dalam model saat ini dan
  dipasangkan dalam `max_pair_km` (2). Selisih waktu berasal dari pick, dan digantikan korelasi silang bentuk gelombang
  jika korelasinya mencapai `min_cc` (0,7). Origin absolut tetap disimpan di samping origin hasil relokasi.
  Ketidakpastiannya relatif, dari pencuplikan ulang bootstrap.

Origin ditulis untuk versi peristiwa yang menjadi dasar perhitungannya; jika peristiwanya sudah berubah, penulisan
ditolak (409) dan versi yang lebih baru yang ditentukan lokasinya. NonLinLoc dan GrowClust adalah program GPL-3 yang
dijalankan sebagai proses terpisah, dibangun oleh `make location-tools` (`scripts/tools/build-location-tools.sh`) ke
`bin/location-tools` (`LOCATOR_TOOLS`). Perintah lainnya: `--event <id>`, `locate`, `corrections` (koreksi waktu
stasiun, diterapkan setelah `corrections.enabled`).

**Magnitudo.** Untuk setiap peristiwa yang dibuat atau diubah: penghilangan respons instrumen menjadi perpindahan, Amax
per aliran (aliran yang memiliki celah di dalam peristiwa, atau yang terpotong rata, tidak disertakan), ML
(`log10(Amax_µm) + c`, dan dengan `ml_distance` juga `a·log10(R) + b·R`, R jarak hiposenter dalam km), Md dari durasi koda (`a + b·log10(τ) + c·Δ`), dan energi (Gutenberg–Richter 1956). Magnitudo
utama adalah yang pertama dalam `magnitude.order` gunung api tersebut (bawaan ML, lalu Md). Saat start,
`MAGNITUDE_BACKFILL` (24 jam) ke belakang dikejar terlebih dahulu.

**Klasifikasi.** Pengklasifikasi mengukur SNR, durasi, waktu naik, peluruhan, kurtosis, frekuensi puncak dan frekuensi
sentroid, serta Frequency Index per stasiun, lalu mengusulkan jenis: dengan aturan berurutan yang dipetakan ke kode
jenis gunung api tersebut, atau dengan model yang dilatih dari peristiwa yang sudah ditinjau (`app.py train`, lalu
`"mode": "model"`). Pengklasifikasi tidak pernah menetapkan jenis. Ia menunggu `lag_s` setelah peristiwa agar datanya
sudah diarsipkan. `app.py evaluate` melaporkan kesesuaiannya dengan analis.

**RSAM dan spektral.** Satu nilai per menit dan stasiun, diterbitkan hanya jika 95 % dari menit itu tersedia. Nilainya
sepenuhnya ditentukan oleh masukan, sehingga perhitungan ulang menerbitkan rekaman yang identik. Sebuah stasiun baru
diproses jika aliran keluarannya ada di registri aliran. Grafik RSAM di konsol menandai menit ketika kendali mutu
menemukan kanalnya terpotong ([noise-qc.md](noise-qc.md)); menit yang tidak dilihat QC secara langsung tidak bertanda. State disimpan di `RSAM_STATE` dan `SPECTRAL_STATE`. Ukuran
spektral, dari kanal vertikal:
- **SSAM:** rata-rata amplitudo mutlak dalam pita berjarak logaritmik (bawaan 16 pita dari 0,25 sampai 25 Hz), dalam
  cacah, pita terendah lebih dulu di `UX0`. Jika dibaca bersama, pita-pita itu adalah spektrogram jangka panjang yang
  digambar konsol.
- **Frequency Index:** log10 dari amplitudo rata-rata di pita atas (bawaan 10–20 Hz) dibagi pita bawah (1–2 Hz).
- **DSAR:** median amplitudo perpindahan di 4,5–8 Hz dibagi median di 8–16 Hz; perpindahan adalah kecepatan yang
  diintegralkan dalam domain frekuensi.

Kedua rasio itu tidak bergantung pada penguatan sensor selama responsnya datar di seluruh pitanya. Aliran memuat
bilangan bulat, sehingga keduanya disimpan ×1000 dan metadata aliran menyatakan skalanya. Pita yang berada di atas
frekuensi Nyquist kanal tidak diterbitkan, begitu pula rasio yang memakainya.

Aplikasi otomatis bekerja pada `main`, dan pada katalog mana pun yang `settings.automatic`-nya memuat `measure`,
`locate`, atau `classify`. Detektor hanya menulis ke `main`.

## Layanan peristiwa

- **Peristiwa** memuat jenis, tingkat kepastian, mode evaluasi (otomatis atau manual) dan status (awal, dikonfirmasi,
  ditinjau, final, ditolak), pick, amplitudo, klasifikasi, dan setiap revisi. `AUTO` adalah jenis yang dicadangkan untuk
  deteksi otomatis; administrator mengelola jenis-jenis lainnya. Setiap penyuntingan dan penghapusan mengirim
  `If-Match: <version>`; versi yang usang ditolak dengan 412 disertai peristiwa terkini, yang ditampilkan konsol untuk
  digabungkan, sehingga dua analis tidak pernah saling menimpa. Penghapusan bersifat lunak
  (`POST /v1/events/{id}/restore` membatalkannya) dan setiap perubahan adalah sebuah revisi
  (`GET /v1/events/{id}/revisions`). Mengubah waktu atau durasi peristiwa mengosongkan hasil pengukurannya sampai diukur
  kembali. Peristiwa otomatis yang ditolak tetap ada di katalog, sehingga kinerja detektor dapat diukur.
- **Berkas:** foto (JPEG, PNG) dan dokumen (PDF, teks, CSV) yang ditambahkan orang pada peristiwa
  (`POST /v1/events/{id}/files`, dengan berkas sebagai isi permintaan), masing-masing hingga 25 MB dan 50 per
  peristiwa. Video tidak diterima; klip kamera dipertahankan dengan tombolnya sendiri. Metadata lokasi dan kamera
  dihapus dari foto, sedangkan orientasi dan waktu pengambilannya disimpan (jam kamera tanpa zona waktu dibaca dalam
  zona gunung api). Siapa pun yang boleh menyunting peristiwa boleh menambahkan berkas, juga pada peristiwa yang sudah
  ditinjau, dan menghapus berkasnya sendiri; peninjau dapat menghapus berkas mana pun, dengan alasan yang masuk ke log
  audit. Peristiwa yang disalin atau diusulkan membawa serta berkasnya. Berkas disimpan di basis data peristiwa,
  sehingga tercakup oleh cadangannya, dan menambah ukurannya: 1.000 foto berukuran 5 MB adalah 5 GB.
- **Kegempaan:** `GET /v1/seismicity` memberikan jumlah dan energi per hari atau per jam, dikelompokkan menurut zona
  waktu gunung api.
- **Origin:** semuanya disimpan, dengan paling banyak `location.max_automatic_origins` origin otomatis per peristiwa
  (20 secara bawaan). Origin utama adalah origin manual terbaru; jika tidak ada, jenis pertama dalam
  `location.preference` gunung api tersebut (manual, relocated, absolute, homogeneous). Peninjau dapat memilih origin lain
  (`PUT /v1/events/{id}/preferred-origin`), dan pilihan itu berlaku sampai ada origin manual baru atau relokasi yang
  diterima. Menulis
  origin tidak mengubah versi peristiwa. Origin memakai nama-nama QuakeML: kedalaman dalam km di bawah permukaan laut
  (negatif di atasnya), elips galat horizontal serta ketidakpastian kedalaman dan waktu, kualitas (RMS, celah azimut,
  jumlah fase dan stasiun, stasiun terdekat), dan satu kedatangan per pick beserta residu, jarak, azimut, dan bobotnya.
  Jika pick berubah, penentu lokasi menghitung kembali lokasi peristiwa itu dan menambahkan sebuah origin.
  `GET /v1/hypocenters` mengembalikan baris ringkas untuk peta dan penampang.
- **Magnitudo:** magnitudo dari aplikasi magnitudo dan magnitudo dari analis (`PUT /v1/events/{id}/magnitude`), disimpan
  berdampingan.
- **Mekanisme fokus:** double couple terbaik dari analis berdasarkan gerak awal P, disimpan dengan
  `PUT /v1/events/{id}/mechanism` bersama peristiwanya (`focal_mechanism`), tanpa mengubah versi peristiwa.
- **Katalog:** `main` adalah catatan resmi. Katalog lainnya bersifat resmi, riset, pelatihan, atau eksternal, dan
  memiliki anggota (pembaca, analis, peninjau, pemilik). Peristiwa dapat disalin ke dalamnya, dibandingkan, dicocokkan,
  diimpor dari QuakeML, dan diusulkan kembali ke main. Setiap peristiwa milik satu katalog dan tidak pernah berpindah.
  Hanya `main` yang menerima peristiwa dari detektor dan menjadi masukan bagi peringatan, penilaian, serta keluaran FDSN
  event dan QuakeML; setiap kueri katalog secara bawaan merujuk ke sana. Anggotanya adalah pengguna atau grup, dan
  perannya berupa binding pada `catalogue:<id>`. Visibilitas katalog adalah `members` (bawaan) atau `platform` (semua
  orang yang masuk dapat membacanya). Salinan mencatat `derived_from` (katalog, peristiwa, versi) dan selanjutnya
  berkembang sendiri; usulan membuat peristiwa berstatus awal di `main` untuk ditinjau analis resmi.
  `GET /v1/catalogues/{id}/compare` mencocokkan peristiwa dengan katalog lain menurut waktu asal (bawaan ±2 s) dan
  stasiun yang sama, lalu melaporkan peristiwa yang ada di keduanya atau hanya di salah satunya, kesesuaian jenis
  sebagai matriks konfusi, dan selisih pick per fase: begitulah pick peserta magang diperiksa terhadap pick resmi.
- **Statistik:** `GET /v1/seismicity/statistics` menghitung, untuk satu jenis magnitudo setiap kali: distribusi
  frekuensi–magnitudo dalam kelas 0,1, Mc dari kelengkungan maksimum ditambah 0,2, b-value dengan likelihood maksimum
  Aki–Utsu beserta ketidakpastian Shi–Bolt dan a-value, b-value terhadap waktu dalam jendela N peristiwa (bawaan 100,
  langkah 10, masing-masing dengan Mc sendiri), serta energi kumulatif dan regangan Benioff per jenis. Jika peristiwa
  pada atau di atas Mc kurang dari 50, b-value tidak diberikan dan alasannya disebutkan; satu jendela memerlukan 20.
- **Proses relokasi** (`/v1/relocations`): peninjau memasukkannya ke antrean; penentu lokasi mengambilnya, melaporkan
  kemajuan, dan mengirim hasil; tidak ada yang ditulis sebelum peninjau menerimanya. Proses yang pengambilnya tidak
  memberi kabar selama 10 menit dapat diambil alih.
- **Peringatan:** `alerts.rules` setiap gunung api (`count`, `energy_j`, atau `magnitude_max` dari jenis peristiwa dalam
  aturan itu selama jendela bergeser `window_s`, dengan tingkat keparahan info, warning, atau critical), dievaluasi oleh
  satu replika setelah setiap perubahan katalog dan setiap 15 detik; setiap transisi disimpan dan diteruskan menurut
  pengaturan rute peringatan. Peristiwa yang dihapus dan ditolak tidak dihitung. Peringatan aktif ketika nilainya
  mencapai ambang dan baru selesai setelah tetap di bawah ambang selama `clear_s` (600 s), sehingga laju yang berada di
  sekitar ambang tidak membuatnya berulang kali aktif dan selesai; hanya satu peringatan terbuka per aturan, dengan
  menyimpan nilai puncaknya dan peristiwa yang menjadi dasarnya. `GET /v1/alert-rules` memberikan nilai terkini setiap
  aturan terhadap ambangnya, `GET /v1/alerts` memberikan daftar peringatan, dan `POST /v1/alerts/{id}/acknowledge`
  mencatat siapa yang menanganinya. Peringatan tidak pernah mengubah tingkat aktivitas; hanya penilaian yang diterbitkan
  yang mengubahnya.
- **Rute peringatan** (dokumen pengaturan `events.routing`): kanal berjenis `telegram` (Bot API), `email` (SMTP dengan
  STARTTLS), `webhook` (transisi sebagai JSON, untuk jembatan ke WhatsApp atau bot lain), dan `slack` (incoming webhook
  yang menerima `{"text"}`, yang juga diterima Mattermost dan Rocket.Chat), dengan rahasia yang dibaca dari berkas. Rute
  dicocokkan menurut gunung api, aturan, tingkat keparahan, dan transisi (bawaan `firing` dan `resolved`); rute dengan
  `escalate_after_s` mengirim satu kali jika peringatan yang cocok masih aktif dan belum diakui setelah selama itu sejak
  dimulai. Pesannya singkat, dalam bahasa yang dikonfigurasi, memuat nilai terhadap ambang dan tautan ke peringatannya.
  Satu replika yang mengirim; setiap pengiriman dicatat di `alert_deliveries`, unik per transisi dan kanal, sehingga
  mulai ulang tidak mengulang ataupun menghilangkan pengiriman. Kegagalan dicoba ulang dengan jeda yang makin panjang
  selama 30 menit, lalu tetap berstatus `failed`. `GET /v1/alert-routing` menampilkan kanal (rahasianya disamarkan) dan
  rute, `GET /v1/alerts/{id}/deliveries` menampilkan siapa diberi tahu apa, dan `POST /v1/alert-routing/test` (admin)
  mengirim pesan uji.
- **Penilaian:** laporan untuk suatu periode dengan bukti yang dibekukan dan alur kerja empat mata; menerbitkannya
  mengubah tingkat aktivitas gunung api (I sampai IV). Laporan berjenis `daily` (satu hari setempat menurut zona waktu
  gunung api), `weekly` (tujuh hari), atau `special` (sampai 31 hari), dengan hanya satu laporan harian atau mingguan
  yang tidak ditarik per gunung api dan periode. Teksnya (ringkasan, interpretasi, dan rekomendasi, dalam bahasa
  Indonesia dan Inggris) serta tingkat yang diusulkan ditulis oleh penyusunnya; cuplikan datanya dihitung layanan dari
  katalog (kegempaan per jenis dan kelompok waktu, total terhadap periode sebelumnya, peristiwa terbesar, peristiwa
  otomatis yang menunggu tinjauan, hiposenter, peringatan yang aktif) dan dibekukan saat diterbitkan, sehingga laporan
  yang terbit menunjukkan apa yang dilihat penyusunnya. Alur kerjanya adalah draft → in_review → published → withdrawn,
  dan dapat dikembalikan ke draft; setiap langkah mengirim `If-Match`, dicatat, dan diterbitkan ke `assessment.v1`.
  Penyusun tidak dapat menerbitkan laporannya sendiri kecuali memegang `events.assessments.publishOwn` (untuk
  observatorium dengan satu orang), dan hal itu dicatat (`self_published`). Perubahan tingkat memerlukan interpretasi
  dan rekomendasi. Laporan yang sudah terbit tidak pernah disunting: koreksi adalah laporan baru, dan menarik sebuah
  laporan tidak mengembalikan tingkat aktivitas.
- **Tingkat aktivitas:** `normal`, `waspada`, `siaga`, `awas`, hanya berubah dengan menerbitkan penilaian, dengan
  riwayatnya (waktu, tingkat, tingkat sebelumnya, penilaiannya, dan siapa yang menerbitkannya) di
  `GET /v1/activity-levels`. Gunung api tanpa riwayat tidak memiliki tingkat sampai penilaian pertamanya yang terbit
  mengusulkannya. Aliran perubahan juga membawa pesan `assessment` dan `level`.
- **Erupsi:** `/v1/eruptions` memuat rentang waktu ketika petugas menyatakan gunung api sedang erupsi, beserta setiap
  langkahnya, dan `/v1/eruption-notes` baris yang ditulis selama itu (lihat [../duty/eruption.md](../duty/eruption.md)).
- **Pertukaran data:** layanan event FDSN dan QuakeML (lihat [standards-exchange.md](standards-exchange.md)).

Tabel Postgres antara lain `events`, `pick_records`, `event_picks`, `amplitudes`, `origins`, `origin_arrivals`,
`moment_tensors`, `event_revisions`, `event_files`, `catalogues`, `relocation_runs`, `alerts`, `alert_transitions`, `alert_deliveries`, `assessments`,
`activity_levels`, dan `events_volcano_settings`. Perubahan disebarkan ke setiap replika (LISTEN) dan disajikan sebagai
Server-Sent Events di `GET /v1/events/stream`, yang diikuti aplikasi-aplikasi. Jika `KAFKA_BROKERS` diisi, layanan ini
menerbitkan perubahan pada main ke `event.catalog.v1` (berurutan, dari outbox), transisi peringatan ke
`alert.activity.v1`, dan transisi penilaian ke `assessment.v1`.

Variabel lingkungan: `EVENTS_ADDR` (:8099), `EVENTS_DATABASE_URL`, `EVENTS_MIGRATE`, `EVENTS_SEED`,
`EVENTS_ROUTING_SEED`, dan `EVENTS_HAZARDS_SEED` (hanya ditulis pada start pertama), `SETTINGS_INTERVAL` (5 s), `EVENTS_REGION`,
`EVENTS_QUAKEML_AUTHORITY`, `EVENTS_SECRETS_DIR`, serta `AUTHZ_*` dan pengaturan token yang dimiliki setiap layanan.
Daftar lengkapnya ada di bagian awal `platform/cmd/events/main.go`.

## Pemilihan fase dan penentuan lokasi di konsol

Aplikasi Peristiwa seismik memiliki ruang kerja helikorder dan seismogram, daftar peristiwa dan halaman peristiwa,
kegempaan, hiposenter, kesesuaian pengklasifikasi, peringatan, dan katalog. Panel samping memuat alat analis
(`src/picker/dock/panels`, logikanya di `src/picker/tools`):
- **Lokasi** (`tools/locate.ts`, `api/locate.ts`): setiap pick P dan S dapat dipakai atau tidak dan diberi bobot, dengan
  salah satu model gunung api atau `homogeneous`, serta kedalaman bebas atau tetap. Panel ini memanggil
  `POST /v1/events/{id}/locate` milik penentu lokasi (`/api/locator/v1`), yang tidak menyimpan apa pun. Hasil uji coba
  dibandingkan dengan solusi utama dan solusi otomatis. Saat disimpan, hasilnya dikirim ke layanan peristiwa sebagai
  origin `manual-` untuk versi peristiwa yang tadi dibaca; penyimpanan terhadap versi usang ditolak.
- **Amplitudo dan magnitudo** (`tools/magnitude.ts`): puncak Wood-Anderson dan akhir koda per stasiun, ML dan Md stasiun
  beserta residunya, disimpan sebagai magnitudo analis (`reviewMagnitude` di `api/tools.ts`).
- **Gerak awal dan mekanisme** (`tools/firstMotion.ts`, `tools/mechanism.ts`): polaritas P (U, D, X), sudut tinggal
  dalam model gunung api dari origin utama, dan double couple terbaik yang digambar sebagai beachball, disimpan dengan
  `reviewMechanism`.
- **Perbaiki pick** (`tools/refine.ts`): pick diselaraskan pada peristiwa acuan dengan korelasi silang, memakai jendela
  dan pita dari pengaturan kemiripan gunung api.
- **Peristiwa serupa**: tetangga dari layanan kemiripan (`useSimilarEvents`, lihat [similarity.md](similarity.md)).
- **Bank filter** (`tools/filterBank.ts`) dan **rotasi ZRT** (`tools/rotation.ts`).

Helikorder dan seismogram berasal dari `@openkaldera/wavecharts` (`console/packages/wavecharts`, di atas zrender). Sebuah
worker mendekode respons bentuk gelombang dan selubung satu kali lalu menyimpannya bersama piramida min/maks; setiap
tampilan meminta satu min dan satu maks per kolom piksel, sehingga biaya menggambar mengikuti lebar layar, bukan jumlah
cuplikan. Filter (Butterworth, fase nol pada jendela yang sudah dimuat, kausal pada data langsung) dan spektrogram juga
berjalan di worker. Baris selubung dan jendela bentuk gelombang yang sudah selesai disimpan di IndexedDB peramban,
sehingga pemuatan ulang langsung menggambar dan hanya mengambil yang belum ada; fdsnws menyimpan respons grafik yang
sudah final di memori (`FDSNWS_CHART_CACHE_MB`, 256), sehingga banyak analis pada satu stasiun hanya memerlukan satu
kali pembacaan arsip. Baris helikorder diselaraskan menurut zona waktu gunung api dan memakai satu skala amplitudo.
Tombol seismogram: roda tetikus memperbesar di posisi kursor dan menyeret menggeser tampilan, `Shift`+roda atau panah
atas dan bawah mengubah amplitudo, `F` menyesuaikan tampilan, `E` menampilkan menit pertama, `Z` memperbesar ke sebuah
kotak, `R` mengembalikan amplitudo, `P` dan `S` menempatkan pick, `U`, `D`, dan `X` menetapkan polaritas, `Delete`
menghapus pick yang dipilih.

Relokasi atas permintaan ada di halaman Hiposenter (`src/hypocentres/relocate`): pilih peristiwa dengan laso, rentang
waktu, atau keluarga kemiripan, mulai prosesnya, lalu terima atau buang hasilnya.

Halaman yang sama menampilkan hiposenter dalam 3D (`src/hypocentres/three`; `show=3d` pada alamat), dengan filter,
warna, dan pilihan yang sama seperti peta dan penampang.
- Permukaan tanahnya adalah model elevasi kembaran digital ([twin.md](../analysis/twin.md#gunung-api)). Tanpa model itu, halaman
  memberitahukannya dan menggambar bidang datar pada ketinggian puncak.
- Skala vertikalnya ×1 kecuali pembaca mengubahnya. Tampilan dari atas, selatan, dan timur hampir sejajar, sehingga
  posisi dapat dibaca terhadap sumbunya.
- Irisan mempertahankan peristiwa dalam jarak tertentu dari sebuah bidang vertikal dan memotong permukaan tanah di
  depannya. Penggeser waktu menampilkan peristiwa sampai suatu waktu, atau bagian terakhir sebelumnya.
- Selubung di sekeliling sebuah peristiwa adalah ketidakpastian 1σ-nya. Bentuk mendatarnya bulat jika hanya sumbu
  horizontal terpanjang yang diketahui.
- Tampilan ini memerlukan WebGL. Tanpa WebGL, halaman mengarahkan ke peta dan penampang. three.js (MIT) disertakan dalam
  bundel dan baru dimuat ketika tampilan ini dibuka. Bingkai hanya digambar jika ada yang berubah.

## Pengaturan

Pengaturan per gunung api berada dalam satu dokumen berversi per gunung api di basis data peristiwa
(`platform/internal/events/volcano_settings.go`, divalidasi dan dilengkapi nilai bawaan saat disimpan), disunting di
Pengaturan → Gunung api dan dibaca setiap aplikasi dari `GET /v1/volcanoes`. Lihat
[../architecture/settings.md](../architecture/settings.md). Blok seismiknya:
- `stations`: stasiun gunung api (NET.STA) yang diolah aplikasi-aplikasi;
- `detector`: `enabled`, `channel` (HHZ; untuk sensor campuran, sampai empat kode menurut urutan prioritas, misalnya
  `HHZ,EHZ,BHZ`: setiap stasiun dibaca pada kode pertama yang mengirim data), `min_stations` (3), `band_hz` ([1, 15]),
  `sta_s`, `lta_s`, `trigger_on`, `trigger_off`, `merge_s`, `split_ratio` (0, mati);
- `mlpicker`: `enabled`, `channels` (HH?), `min_stations` (3);
- `location`: `summit`, `radius_km`, `max_depth_km`, `vp_km_s`, `vp_vs`, `method`, `model` (lapisan bernama dan
  berversi; ubah `version` jika lapisannya berubah), `models`, `search`, `corrections`, `relocation`, `preference`;
- `magnitude`: `streams`, `types`, `ml_constant`, `ml_distance` (`a` dan `b`; jika tidak ada, tanpa koreksi jarak; tentukan kembali
  `ml_constant` setelah mengubahnya, dan peristiwa tanpa origin dianggap berada di bawah puncak), `pre_filter`, `water_level`, `order`, `md`, `wa`;
- `classification`: `mode`, `model`, `streams`, `mapping`, `thresholds`, `lag_s`, dan pengaturan pengukuran;
- `rsam`: `enabled`, `input_channel` (HHZ, atau daftar seperti di atas: kode pertama yang dimiliki setiap stasiun),
  `lag_s` (120); `spectral`: sama, ditambah pita `ssam`, `fi`, dan `dsar`;
- `alerts.rules`; `waveforms.mains_hz` untuk filter notch.

## Izin

Bagian `events.*` dalam `contracts/authz/permissions.yaml` (lihat [../architecture/auth.md](../architecture/auth.md)).
Sebagian besar berlaku pada katalog atau peristiwa: pembaca membaca; analis membuat peristiwa dan penilaian; editor
mengubah peristiwa yang boleh mereka sunting; peninjau meninjau, mengusulkan, mengimpor, mengantrekan proses relokasi,
dan mengubah pengaturan gunung api (`events.settings.update` berlaku pada platform). Aplikasi memiliki relasinya
sendiri: `measurer` (`events.events.measure`), `locator` (`events.events.locate`, `events.relocations.work`), dan
`classifier` (`events.events.classify`); detektor adalah analis di `main`. `service.yaml` setiap layanan mendaftar apa
yang dipanggilnya. API uji coba penentu lokasi menanyakan kepada IAM (`LOCATOR_IAM_URL`) apakah pemanggil memegang
`events.events.update` pada peristiwa itu. Aplikasi Peristiwa seismik mendeklarasikan izinnya di
`console/apps/picker/src/index.tsx`.

## Menjalankan dan menguji

- **Secara lokal:** `make demo` (`scripts/local/demo.sh up`) menjalankan stack dan, jika `SCI_PYTHON` menunjuk ke Python
  yang memiliki ObsPy, NumPy, SciPy, dan scikit-learn, juga aplikasi-aplikasinya. Penentu lokasi memerlukan
  `make location-tools`; pemilih fase pembelajaran mesin hanya berjalan dengan `MLPICKER=1` dan SeisBench terpasang.
  Lihat [../getting-started/running.md](../getting-started/running.md).
- **Pengujian unit:** `cd services/<name> && python -m pytest -q tests` pada data sintetis; `make python-check`
  menambahkan ruff dan mypy. Pengujian penentu lokasi juga menjalankan NonLinLoc dan GrowClust jika alatnya sudah
  dibangun; `MLPICKER_REAL_MODEL=1` menjalankan PhaseNet yang sebenarnya. Layanan peristiwa:
  `go test ./internal/events/` di `platform`, yang memerlukan `TEST_POSTGRES_URL`.
- **Ujung ke ujung** (lihat [../getting-started/testing.md](../getting-started/testing.md)): `make e2e-waveform`
  (gateway sampai arsip dengan kegagalan yang disengaja), `scripts/e2e/picker-locate.sh` (uji coba lokasi,
  penyimpanannya, dan sebuah proses relokasi), `scripts/e2e/picker-tools.sh` (gerak awal, magnitudo analis, QuakeML),
  `scripts/e2e/exchange.sh`, dan `scripts/e2e/alert-routing.sh`.
- **Di kluster:** `deploy/k8s/base/` memiliki satu folder per layanan (`events`, `ingest`, `seedlink`, `wavearchive`,
  `fdsnws`, `detector`, `mlpicker`, `locator`, `magnitude`, `classifier`, `rsam`, `spectral`).
