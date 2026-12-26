<!-- Translated from ../../measurements/cameras.md version 2593021eb130 -->

# Kamera

Kamera tetap, baik cahaya tampak maupun termal (CCTV), sampai ke platform melalui tiga cara: foto, yang dikirim agen
stasiun sebagai aliran segmen; video, yang direkam di stasiun ke dalam penyangga bergulir dan hanya klip yang diminta
yang diunggah; dan video langsung, yang diputar melalui relai dan tidak pernah disimpan. Aplikasi Kamera
(`console/apps/cameras`) menampilkan ketiganya. Untuk foto, kamera tidak memerlukan layanan sendiri: kamera adalah
sebuah aliran inventaris dan sebuah pengumpul pada agen.

## Foto dan klip

Inventaris mendeklarasikan setiap kamera sebagai aliran `image` (format `jpeg` atau `png`) atau aliran `video` (`mp4`).
`segment_seconds` aliran itu adalah interval kamera, dan `sensor`-nya adalah nama yang ditampilkan konsol. Penerimaan
(ingest), penyimpanan, dan indeksnya sama dengan setiap aliran segmen: byte yang dialamatkan menurut isinya dan satu
rekaman `segment.meta.v1` per berkas.

Pengumpul segmen pada agen (`AGENT_SEGMENTS`, `edge/internal/segments`) memiliki dua mode kamera:
- **Snapshot.** `"snapshot": {"url", "every", "username", "password", "max_spool"}` mengambil URL snapshot kamera pada
  interval tetap (bawaan 1 menit, dimulai pada kelipatan interval yang utuh sehingga semua kamera selaras). Setiap
  bingkai diberi nama menurut waktu UTC-nya dan disimpan di spool sampai platform menyimpannya. Selama koneksi terputus,
  spool menampung paling banyak `max_spool` byte (bawaan 1 GiB), dengan membuang yang terlama lebih dahulu.
- **Klip.** `"patterns": ["*.mp4"]` mengunggah berkas yang ditulis perekam milik kamera sendiri ke sebuah folder. Waktu
  klip berasal dari namanya (`"timing": "name"`: `20261129T101500Z`, `20261129_101500`, atau detik Unix) atau dari
  penulisan terakhirnya (`"timing": "mtime"`, dianggap sebagai akhir klip).

Agen menghapus EXIF, XMP, IPTC, dan komentar dari setiap foto tanpa mengodekannya ulang, sehingga tag GPS tidak pernah
keluar dari stasiun.

API data menyajikannya; akses baca berlaku per stasiun, seperti untuk setiap aliran:
- `GET /v1/segments/streams?kind=image,video`: aliran yang boleh dibaca pemanggil, masing-masing dengan berkas terbaru
  dan pertamanya serta jumlah berkas dan byte-nya, secara keseluruhan dan dalam 24 jam terakhir;
- `GET /v1/segments` dengan paling banyak 50 `sid`, `order=desc`, dan `limit`, sehingga galeri menampilkan halaman dari
  yang terbaru lebih dahulu lintas kamera;
- `GET /v1/segments/histogram` (berkas dan byte per bucket) dan `GET /v1/segments/usage` (total dalam satu jendela,
  dapat pula per bucket);
- `GET /v1/segments/content`: foto atau klip secara inline, dengan dukungan Range sehingga video dapat dilompati, dalam
  sandbox (`Content-Security-Policy: sandbox`, `nosniff`). `thumb=1` mengembalikan pratinjau JPEG 480 piksel dari sebuah
  foto, yang dibuat pada permintaan pertama (empat sekaligus) dan disimpan di bawah `thumbs/` di penyimpanan segmen,
  tempat pratinjau itu dapat dibuat lagi bila hilang. Setiap backend menjawab permintaan Range (satu pembacaan berentang
  dari penyimpanan objek per lompatan), sehingga klip yang panjang pun dapat dilompati.

## Video langsung

MediaMTX berjalan sebagai `live-relay` di observatorium, tempat relai itu dapat menjangkau kamera. Setiap umpan adalah
path relai `live/<id>` yang sumbernya adalah aliran kamera (RTSP, RTSPS, RTMP, SRT, atau HLS). Browser memutarnya
melalui WebRTC (WHEP), biasanya tertinggal kurang dari satu detik: pensinyalan melewati konsol (`/api/live-relay/`), dan
videonya langsung menuju port 8189 relai (UDP, beralih ke TCP bila gagal). Relai menarik sebuah kamera hanya selama ada
yang menonton, sehingga koneksi kamera membawa satu aliran berapa pun jumlah penontonnya. Umpan yang ditandai selalu
aktif ditarik sepanjang waktu, paling banyak `warm_per_site` per tempat (bawaan 2); umpan selalu aktif yang tidak
memiliki gambar selama `offline_warn_minutes` (bawaan 10) menjadi insiden kesehatan. `page_sessions` (bawaan 6)
membatasi sesi video yang dipegang satu halaman konsol, sehingga kisi yang besar tidak dapat membanjiri tautan radio.

Layanan `live` (`platform/cmd/live`, :8096) menyimpan umpan di PostgreSQL (`LIVE_DATABASE_URL`; sebuah berkas pada
pengembangan):
- sebuah umpan memiliki tempatnya (tempat mana pun di registri), aset kamera di sana (opsional), nama, ID, alamat aliran
  (dan sub-aliran beresolusi lebih rendah, opsional), nama pengguna dan kata sandi, dan transport RTSP;
- kata sandi disegel dengan AES-256-GCM di bawah `LIVE_SECRET_KEY` dan dapat diisi atau dihapus tetapi tidak pernah
  dapat dibaca kembali. Kehilangan kunci itu berarti memasukkan ulang semua kata sandi;
- alamat aliran dapat menyebut host internal, sehingga hanya orang yang mengelola umpan itu yang melihatnya, dan alamat
  itu tidak boleh berisi kredensial;
- setelah setiap perubahan, dan setiap menit agar relai yang dimulai ulang pulih, layanan menulis umpan ke relai melalui
  API kendalinya (`LIVE_RELAY_API`). Path yang pengaturannya tidak berubah tidak ditulis ulang, sehingga penontonnya
  tidak terputus. Path di luar `live/` dibiarkan.

Relai bertanya kepada layanan tentang setiap tindakan (MediaMTX `authMethod: http`, dengan `LIVE_HOOK_KEY`). Menonton
memerlukan token sesi dalam permintaan WHEP dan `live.feeds.watch` pada umpan itu; umpan di tempat yang lokasinya
dibatasi juga memerlukan `live.feeds.watchRestricted` pada tempat itu. Umpan yang tidak boleh dilihat seorang penonton
tidak dicantumkan dalam daftar, sehingga nama umpan tidak mengungkap tempat yang dibatasi. Akun milik relai sendiri
boleh melakukan apa saja; selain itu semuanya ditolak, termasuk memublikasikan ke path sebuah umpan.

Video langsung tidak direkam oleh relai. Apa yang dilihat sebuah kamera ada di fotonya dan di penyangga rekaman stasiun.

## Merekam di stasiun

Selusin aliran HD yang terus-menerus menghasilkan 250–500 GB sehari, lebih dari yang dapat dibawa tautan lapangan,
sehingga video tetap berada di tempatnya direkam. Rekaman agen (`AGENT_RECORDINGS`, `edge/internal/recorder`) adalah
sebuah daftar JSON, satu entri per kamera:

```json
[{"sid": "FDSN:XX_STN02_CM_V_V_V", "dir": "/var/lib/kaldera/rec/crater",
  "record": {"url": "rtsp://10.0.0.21/stream1", "username": "viewer", "password_file": "/etc/kaldera/cam1.pw",
             "transport": "tcp", "segment": "60s"},
  "keep": "168h", "max_bytes": 200000000000}]
```

- **Agen yang merekam** bila `record` diisi: ffmpeg (`AGENT_FFMPEG`) menyalin aliran tanpa mengodekannya ulang ke satu
  MP4 per segmen, yang diberi nama menurut waktu mulai UTC-nya. Agen memulainya ulang dengan jeda yang makin panjang,
  melaporkannya gagal setelah berulang kali cepat berhenti atau bila tidak ada berkas yang ditulis selama tiga segmen,
  dan memangkas folder sesuai `keep` dan `max_bytes`, yang terlama lebih dahulu.
- **NVR yang merekam** bila `record` tidak ada: agen hanya mengindeks folder perekam itu (`patterns`, `timing` name atau
  mtime, `period`) dan tidak pernah menghapus apa pun di sana. Nama berkas dibaca sebagai UTC.

Setiap heartbeat membawa indeks setiap penyangga: berkas terlama dan terbaru, jumlah berkas, byte, rentang yang tercakup
(paling banyak 50, celah terlama digabungkan lebih dahulu), dan status perekam. Layanan live menampilkannya
(`GET /v1/recordings/buffers`).

## Klip

Klip adalah sebuah jendela dari penyangga satu kamera, yang diunggah sebagai berkas-berkas penyangga yang bertumpang
dengannya (berkas aliran segmen, sehingga disimpan, diindeks, dan disajikan seperti di atas). Klip diminta melalui dua
cara:
- **Aturan pemicu** (`PUT /v1/recordings/rules`, disunting di konsol): per gunung api, berisi kamera, sumber (peristiwa
  katalog seismik, disaring menurut jenis dan magnitudo; atau alarm, disaring menurut sumber dan tingkat keparahan),
  detik sebelum dan sesudah (setelah durasi peristiwa), dan apakah klipnya disimpan permanen. Alarm tentang sebuah
  sungai atau stasiun hanya cocok dengan aturan yang menyebut sumbernya. Layanan live membaca layanan events dan alarm
  setiap 30 detik untuk enam jam terakhir; satu peristiwa atau alarm diminta satu kali per kamera.
- **Secara manual**: analis atau operator meminta jendela mana pun sampai satu jam selama penyangga masih menyimpannya.

Layanan live mengirimkan klip yang masih terbuka kepada setiap stasiun di dalam keadaan yang diinginkan (desired state)
stasiun itu (`PUT /v1/stations/{id}/desired-state/clips` pada layanan perangkat), sehingga tidak ada yang membuka
koneksi ke stasiun. Agen mengunggahnya satu per satu, mengingat apa yang sudah dikirim meskipun dimulai ulang,
mempertahankan berkas dari jendela yang diminta melewati `keep` sampai klipnya selesai, dan melaporkan setiap klip dalam
heartbeat-nya: menunggu, mengunggah, selesai, sebagian (penyangga hanya menyimpan sebagian), tidak ada (sudah terhapus
karena terlalu lama atau tidak pernah direkam), atau gagal. Klip yang belum selesai tujuh hari setelah jendelanya
menjadi kedaluwarsa.

## Bandwidth

Unggahan video (klip, dan pengumpul berkas `video/*`) berbagi satu token bucket pada `AGENT_VIDEO_RATE` (bawaan 1
Mbit/s) dan berhenti sementara selama pembacaan agen sendiri menumpuk (lebih dari 256 KiB menunggu) atau selama URL
status mana pun di `AGENT_YIELD_TO` (`/v1/status` milik gateway kantor) melaporkan lebih dari 256 KiB waveform yang
menunggu. Foto, RINEX, dan pembacaan tidak pernah dibatasi. Gateway tidak membawa video.

## Masa simpan

Setiap berkas kamera yang tersimpan memiliki kelas: **still** (aliran gambar), **clip** (video), atau **event** (berkas
apa pun yang bertumpang dengan jendela klip yang disimpan permanen: terkait peristiwa, atau disematkan oleh operator).
Setiap kelas berpindah ke tingkat dingin setelah `cold_after_days` dan dihapus setelah `delete_after_days` (0 berarti
tidak pernah; berkas yang terkait peristiwa tidak pernah dihapus).
- **Nilai bawaan** adalah berkas milik situs (`LIVE_RETENTION_FILE`, ConfigMap `camera-retention` di overlay), yang
  dibaca saat dimulai:
  ```json
  {"classes": {"still": {"cold_after_days": 90, "delete_after_days": 1825},
               "clip": {"cold_after_days": 7, "delete_after_days": 30},
               "event": {"cold_after_days": 365, "delete_after_days": 0}},
   "delete_delay_days": 7, "capacity_bytes": 0}
  ```
  `capacity_bytes` adalah kapasitas yang dipakai proyeksi penyimpanan bila penyimpanan segmen tidak melaporkan disknya.
- **Pengaturan khusus per aliran** ada di basis data layanan live, dan diubah oleh operator di konsol tanpa memulai
  ulang layanan (`PUT /v1/recordings/retention/{sid}`).
- **Tingkat dingin** adalah bucket kedua (`SEGMENTS_COLD_BUCKET`) atau folder (`SEGMENTS_COLD_DIR`); layanan ingest dan
  API data membaca dari kedua tingkat. Pemindahan menyalin, memeriksa ukuran, lalu menghapus salinan di tingkat panas.
- **Penghapusan ditunda dan dicatat.** Putaran per jam (`LIVE_RETENTION_EVERY`; satu replika pada satu waktu)
  menjadwalkan setiap berkas yang kedaluwarsa untuk dihapus setelah `delete_delay_days`, dan sementara itu
  memindahkannya ke tingkat dingin. Operator dapat membatalkan penghapusan yang tertunda. Pada saat jatuh tempo, berkas
  yang kini tercakup oleh klip yang disimpan permanen dipertahankan; yang lain dihapus dari penyimpanan dan indeks.
  Setiap penghapusan tetap tercantum (`GET /v1/recordings/deletions`) dengan kelas, ukuran, alasan, dan siapa yang
  memutuskannya.

## Di konsol

- **Dinding:** bingkai terbaru dari setiap kamera, disegarkan setiap 15 detik, kamera bermasalah lebih dahulu. Sebuah
  kamera terlambat bila bingkai terbarunya lebih tua dari tiga interval ditambah 90 detik, dan berhenti setelah dua
  belas. Kamera yang belum pernah mengirim apa pun berstatus menunggu, bukan bermasalah.
- **Halaman kamera:** bingkai atau klip terbaru, berkas dan byte dalam 24 jam terakhir dan secara keseluruhan, proyeksi
  untuk setahun, dan satu hari sebagai 24 batang jam yang diwarnai menurut porsi bingkai yang diharapkan yang tiba.
- **Galeri:** kamera dan sebuah jendela, yang terbaru lebih dahulu, dikelompokkan per hari. Penampil berpindah dengan
  tombol panah, memutar foto sebagai time-lapse, dan mengunduh. Pencarian disimpan di alamat.
- **Penyimpanan:** apa yang disimpan kamera, porsinya dari seluruh penyimpanan, setahun pada laju saat ini, byte per
  hari selama 30 hari, porsi setiap kamera, dan proyeksi kapan penyimpanan segmen penuh, dengan masa simpan yang
  membuatnya mendatar. Aplikasi Penyimpanan menampilkan berkas kamera di bawah "Berkas stasiun".
- **Rekaman:** penyangga setiap kamera sebagai pita sepanjang waktu (rentang yang tercakup dan celah), permintaan
  klipnya pada pita dan dalam tabel beserta kemajuannya. Analis dan operator meminta sebuah jendela dengan menyeret pada
  pita; operator menyimpan klip secara permanen.
- **Halaman peristiwa** (Peristiwa seismik) menampilkan apa yang diambil kamera gunung api di sekitar peristiwa: dari
  setiap kamera, gambar yang paling dekat dengan awalnya, dan gambar-gambar kamera itu dari sedikitnya lima menit
  sebelum sampai lima menit sesudahnya. "Simpan ke peristiwa" menyalin gambar ke berkas peristiwa, yang tidak dijangkau
  retensi. Klip dari waktu itu ditampilkan dengan tombol Pertahankan, dan stasiun yang penyangganya masih menyimpan
  waktu peristiwa dapat dimintai videonya.
- **Retensi:** nilai bawaan situs per kelas, pengaturan khusus per kamera, aturan pemicu klip, dan penghapusan, yang
  masih tertunda dapat dibatalkan.
- **Langsung:** umpan yang dikelompokkan menurut tempat, masing-masing diputar hanya ketika seseorang menekan Tonton
  langsung, dengan status dan jumlah penontonnya. Operator menambah, mengubah, dan menghapus umpan di sini. Halaman
  sebuah tempat memiliki tab Kamera langsung bila tempat itu memiliki umpan.

## Menjalankannya

`make demo` menjalankan `camsim` (`edge/cmd/camsim`), kamera kawah simulasi dengan bingkai cahaya tampak dan termal
sintetis di sebuah URL snapshot dan klip time-lapse 5 menit bila ffmpeg terpasang. Agen ST01 mengambil fotonya. Dengan
MediaMTX dan ffmpeg, agen ST01 merekam kamera langsung simulasi ke penyangga enam jam dan mengunggah klip yang diminta;
jika tidak, agen itu mengunggah klip time-lapse. `make e2e-camera-recording` memeriksa perekaman, permintaan klip,
aturan, dan masa simpan terhadap demo. Bila MediaMTX terpasang (`brew install mediamtx`), demo juga menjalankan relai,
layanan `live`, dan dua kamera langsung simulasi (`camsim -live`) dengan umpan di ST01 dan pos Alpha. Alamat relai di
kluster ada di [pemasangan](../operations/deployment.md).
