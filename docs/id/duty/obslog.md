<!-- Translated from ../../duty/obslog.md version d57ab1a625d0 -->

# Log pengamatan dan laporan berkala

Log pengamatan memuat pengamatan visual yang ditulis petugas jaga di pos pengamatan. Laporan berkala (6-jaman, harian,
mingguan, dan evaluasi bulanan) disusun drafnya dari data platform, dilengkapi oleh seorang pengamat, ditandatangani
oleh orang kedua, dan diterbitkan melalui Broadcast. Aplikasi konsolnya adalah `console/apps/obslog`. Layanannya
adalah `platform/cmd/obslog` dengan kode di `platform/internal/obslog`, dan kontraknya
`contracts/openapi/obslog.yaml`.

## Yang disimpan

| Hal | Penjelasan |
|---|---|
| Pos | Pos pengamatan sebuah gunung api: tempatnya, arah dari pos ke puncak (dipakai untuk menggambar apa yang terlihat dari pos), jaraknya, aliran kamera opsional, dan apakah pos itu aktif. |
| Giliran jaga | Penjagaan satu pos selama beberapa jam (`settings.shift_hours`: 4, 6, 8, 12, atau 24, mulai dari `shift_start_hour`, dalam zona waktu gunung api). Dibuka oleh entri pertamanya; terbuka atau ditandatangani. |
| Entri | Satu pengamatan: waktu, cuaca, jarak pandang, keterlihatan puncak, kepulan (warna, intensitas, tinggi di atas puncak, arah hanyut), rentetan guguran, runtuhan batu, atau awan panas (arah, jarak luncur, jumlah, tempat), sinar api, suara, catatan, dan paling banyak 6 bingkai kamera. |
| Laporan | Laporan berkala untuk sebuah gunung api, jenis, dan periode: datanya, narasi dan rekomendasi, versi, dan laporan yang dikoreksinya. Laporan bergerak draf → diajukan → ditandatangani. |
| Templat laporan | Tata letak laporan satu gunung api untuk jenis yang dipilih: bahasa, kop surat, catatan kaki, dan daftar blok yang berurutan. Opsional. |
| Publikasi | Penyerahan laporan yang sudah ditandatangani ke Broadcast, dengan status dan jumlah pengirimannya. |
| Pengaturan | Panjang dan awal giliran jaga, grup Broadcast tujuan penerbitan laporan, dan prioritas Broadcast. |
| Riwayat | Setiap langkah setiap laporan, yang terbaru paling akhir, tidak pernah diubah. |
| Papan | Susunan atau templat dari aplikasi [Korelasi](../analysis/correlate.md), disimpan di sini. |

## Log

Sebuah entri masuk ke giliran jaga posnya yang mencakup waktunya; pos yang tidak aktif tidak menerima entri, dan pos
yang memiliki entri dipertahankan (jadikan tidak aktif alih-alih menghapusnya). Entri dapat diubah atau dihapus selama
giliran jaganya masih terbuka. Menandatangani giliran jaga memerlukan sedikitnya satu entri dan membekukan giliran itu
beserta setiap entri di dalamnya, di basis data: trigger menolak setiap UPDATE atau DELETE pada giliran jaga yang
sudah ditandatangani atau pada entrinya (SQLSTATE 55000), dan entri baru untuk jam-jamnya ditolak.

## Laporan dan datanya

Periodenya memakai zona waktu gunung api, sebagaimana disebut oleh layanan peristiwa: laporan 6-jaman mulai pukul 00,
06, 12, atau 18 waktu setempat; laporan harian adalah satu tanggal setempat; laporan mingguan adalah tujuh hari sejak
suatu tanggal; evaluasi bulanan adalah satu bulan kalender. Hanya ada satu versi pertama per gunung api, jenis, dan
periode.

Data sebuah draf dibaca ketika draf dibuat dan dibaca lagi ketika disegarkan, dari layanan-layanan pemiliknya, sebagai
`service:obslog`. Tidak ada yang disalin ke layanan-layanan itu, dan datanya dibekukan bersama laporan ketika
ditandatangani:
- peristiwa: jumlah peristiwa per jenis dan ringkasan kegempaan, tingkat aktivitas pada awal dan akhir periode,
  perubahannya, serta penilaian yang diterbitkan di dalamnya;
- arsip waveform: RSAM (aliran `RS` dari stasiun yang memantau gunung api itu), tingkat dan puncak per bin;
- deformasi: perubahan panjang garis dan tilt radial selama periode, atau selama 30 hari sebelum akhir periode jika
  periodenya lebih pendek dari 7 hari;
- lahar: hujan per sungai, deteksi aliran, dan lahar;
- penerbangan: notis yang dikirim dalam periode;
- log pengamatan periode itu: tinggi kepulan, aktivitas per arah, jarak luncur terjauh, sinar api, dan entri-entrinya.

Setiap bagian memiliki status: `ok`, `unavailable` (layanannya gagal), `forbidden` (principal itu tidak boleh
membacanya), atau `not_configured`. Laporan enam-jaman dan harian dibagi ke dalam bin per jam, laporan mingguan dan
bulanan per hari.

Tingkat aktivitas dan penilaian aktivitas tetap milik layanan peristiwa (aplikasi Penilaian aktivitas). Laporan
mengutip tingkat itu dan menautkan penilaian pada periodenya; laporan tidak pernah menetapkan tingkatnya. Editor
penilaian menampilkan pengamatan visual periode itu, yang dibaca dari layanan ini.

## Templat laporan

Tanpa templat, laporan berisi narasi dan rekomendasi. Peninjau dapat memberi sebuah gunung api templatnya sendiri di
**Log pengamatan → Pengaturan → Templat laporan**, mulai dari contoh atau dari berkas JSON yang diimpor. Templat itu
milik gunung api tersebut dan menyebut jenis laporan yang memakainya, sehingga laporan mingguan dapat memilikinya
sementara laporan harian tidak. Tidak ada tata letak observatorium mana pun yang tertanam di dalam platform.

Templat ditulis langsung di halamannya, dengan data periode terakhir di dalamnya: kop surat, judul, teks, tabel, grafik,
foto, tanda tangan, dan halaman baru. Setiap teks menyatakan bagaimana ia dimulai dalam laporan baru. Pilih paragraf,
lalu tentukan di **Di setiap laporan**; hanya paragraf itu yang berubah:

| Di setiap laporan | Yang terjadi |
|---|---|
| Teks standar | Kata-kata templat, dengan angka periode itu diisikan. |
| Diulang, tetapi harus dikonfirmasi | Kata-kata laporan sejenis terakhir yang ditandatangani. Seseorang harus mengonfirmasi bahwa isinya masih berlaku; konfirmasi itu gugur ketika kata-kata atau angkanya berubah. |
| Ditulis setiap kali | Dimulai kosong. Kata-kata di templat adalah petunjuk bagi penulisnya dan tidak ikut dicetak. |

Ketik `{` di teks, judul, atau keterangan untuk memilih nilai menurut namanya. Nilai itu disimpan sebagai kode dalam
kurung kurawal:
`{period}`, `{quakes.total}`, `{quakes.compare}`, `{plume.max}`, `{rockfall.list}`, `{rain.max}`, `{lahar.count}`,
`{line.<id>.change}`, dan lainnya. Nilai yang tidak diukur siapa pun tidak memiliki angka: kodenya tetap ditandai di
dalam teks, dan laporan tidak dapat diajukan sampai seseorang menulis bagian itu sendiri atau menghilangkan bloknya.
Tabel menampilkan gempa, guguran dan awan panas, hujan, atau jarak terukur. Grafik menampilkan gempa dan jarak hingga
180 hari, atau hujan dan tinggi kepulan selama periode itu. Foto berformat JPEG atau PNG, paling besar 2 MB; konsol
mengecilkan yang lebih besar.

### Editor

Templat dan draf laporan memakai editor yang sama. Editor menampilkan halaman A4, dan halamannya berakhir di tempat yang
sama dengan PDF: paragraf, butir daftar, tabel, grafik, atau foto tidak pernah terpotong, dan judul selalu bersama isi
sesudahnya. Di ponsel, dokumen tampil sebagai satu halaman panjang.

| Untuk | Lakukan |
|---|---|
| Memformat | Pakai bilah alat, atau Ctrl/⌘ dengan B, I, U, Z. Ketik `# `, `## `, atau `### ` untuk judul utama, judul bagian, atau subjudul, dan `- ` atau `1. ` untuk daftar. |
| Menyisipkan tabel, grafik, foto, judul, tanda tangan, atau halaman baru | Ketik `/`, atau pakai **Sisipkan**. Foto juga dapat ditempel atau dijatuhkan ke laporan. |
| Menyisipkan nilai | Ketik `{` atau `@`, atau pakai **Nilai**. |
| Memindahkan blok | Seret pegangan di sampingnya, atau tekan Alt+Shift+↑ atau ↓. |
| Mengubah isi tabel atau grafik | Klik tabel atau grafik itu; pengaturannya ada di panel kanan. |

Draf laporan tersimpan sendiri dua detik setelah pengetikan berhenti. Jejak audit mendapat satu catatan untuk setiap
orang per sepuluh menit penulisan, bukan satu untuk setiap penyimpanan. Jika sementara itu orang lain mengubah laporan
yang sama, penyimpanan ditolak, halaman berhenti menerima perubahan dan menawarkan versi terbaru; tulisan siapa pun tidak
tertimpa. Templat hanya tersimpan dengan **Simpan templat**, karena memengaruhi semua laporan berikutnya.

Laporan dapat memiliki blok yang tidak ada di templatnya. Blok templat yang dihapus dari laporan tercantum di
**Dihilangkan dari laporan ini** dan dapat dikembalikan. **Sebelum mengajukan** mencantumkan hal yang belum ada atau
harus dikonfirmasi. Tampilan **Data** menunjukkan semua yang dicatat platform untuk periode itu.

Laporan yang sudah dibuat drafnya mempertahankan tata letaknya ketika templat berubah. **PDF** membuka jendela cetak
peramban; pilih "Simpan sebagai PDF". Chrome dan Edge menambahkan catatan kaki dan nomor halaman. Laporan yang belum
ditandatangani menyatakannya di setiap halaman.

Asisten dapat menyusun draf paragraf yang ditulis setiap kali. Asisten tidak dapat mengubah teks standar atau teks yang
diulang, mengonfirmasi apa pun, atau menambahkan foto, dan tidak ada yang disimpan
sampai seseorang mengubah atau mengajukan laporan itu, atau menekan Ctrl/⌘+S.

Hasil ekspor tidak menyertakan logo, karena logo disimpan terpisah dari templat.

## Aturan dua orang dan sifat tidak dapat diubah

Seorang analis menyusun draf laporan, menulis narasi dan rekomendasi, lalu mengajukannya. Seorang peninjau yang tidak
menulis maupun mengajukannya menandatanganinya, setelah periodenya berakhir, atau mengembalikannya dengan komentar.
Laporan yang sudah ditandatangani dibekukan di basis data: sebuah trigger menolak setiap UPDATE atau DELETE, dan
sebuah CHECK memastikan penanda tangan berbeda dari penulis.

Koreksi adalah versi draf baru yang menyebut laporan yang dikoreksinya, menyalin teksnya, membaca ulang datanya, dan
menyatakan apa yang berubah. Sebuah laporan memiliki paling banyak satu koreksi, sehingga koreksi membentuk rantai.
Siapa yang mengoreksi sebuah laporan, publikasinya, dan riwayatnya disimpan di samping baris itu, tidak pernah ditulis
ke dalamnya.

## Penerbitan

Seorang peninjau menerbitkan laporan yang sudah ditandatangani satu kali. Layanan ini, sebagai `service:obslog`,
membuat satu siaran email ke grup-grup dalam `settings.broadcast_groups` dengan prioritas
`settings.broadcast_priority`, dalam bahasa Indonesia dan Inggris dengan narasi sebagaimana ditulis, lalu mengajukan
dan mengirimkannya. Jika kebijakan Broadcast menghendaki persetujuan, token orang yang menerbitkan memberikannya,
sehingga aturan dan audit Broadcast sendiri tetap berlaku. Publikasi yang gagal atau tidak disetujui dapat dicoba
ulang. Jumlah pengiriman dibaca kembali dari Broadcast. Prioritasnya rutin atau imbauan: peringatan memerlukan
peringatan CAP, sedangkan laporan berkala bukan peringatan CAP, dan Broadcast menahan pesan rutin selama jam tenangnya
(halaman laporan kemudian menyatakannya). Konsol juga memiliki tampilan cetak untuk setiap laporan. Laporan
yang memakai templat dikirim sebagai teks biasa, tanpa tabel, grafik, dan gambar.

## Siapa boleh melakukan apa

Izin berada pada platform (bagian `obslog.*` di `contracts/authz/permissions.yaml`):
- pembaca membaca log dan laporan;
- kontributor menulis entri dan menandatangani giliran jaganya;
- analis menyusun draf, mengubah, menyegarkan, mengajukan, dan mengoreksi laporan;
- peninjau menandatangani dan mengembalikan laporan, menerbitkannya, serta mengelola pos,
  pengaturan, dan templat laporan.

## Konfigurasi

| Variabel | Arti |
|---|---|
| `OBSLOG_ADDR` | Alamat dengar, bawaan `:8118`. |
| `OBSLOG_DATABASE_URL` | PostgreSQL; wajib di produksi. Tanpa ini, semuanya disimpan di memori. |
| `OBSLOG_MIGRATE` | `auto` (bawaan) menerapkan migrasi; `check` menolak berjalan selama masih ada yang tertunda. |
| `OBSLOG_EVENTS_URL`, `OBSLOG_FDSNWS_URL`, `OBSLOG_REGISTRY_URL`, `OBSLOG_DEFORMATION_URL`, `OBSLOG_LAHAR_URL`, `OBSLOG_AVIATION_URL` | Layanan tempat data laporan dibaca. Sumber yang tidak diisi dilaporkan sebagai `not_configured`. |
| `OBSLOG_BROADCAST_URL` | Broadcast; wajib di produksi. |
| `OBSLOG_TOKEN`, `OBSLOG_TOKEN_FILE` | Token milik layanan ini sendiri (`service:obslog`); berkasnya dibaca pada setiap pemakaian. |

Variabel yang biasa, `TOKENS_FILE`, `SIGNING_PUBLIC_KEYS_FILE`, `AUTH_REVOCATIONS_URL`, dan `AUTHZ_*`, juga berlaku.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` membuat basis data, menerbitkan token layanan, menjalankan
  `obslog seed` (pos contoh di sekitar gunung api pertama di registri, pengamatan contoh selama tiga hari, dan dua
  laporan harian, semuanya ditandai sebagai contoh; hanya jika belum ada pos), dan memulai layanan di :8118.
- **Pengujian:** `go test ./internal/obslog/` berjalan pada penyimpanan di memori yang menerapkan aturan yang sama.
  Isi `TEST_POSTGRES_URL` untuk menjalankannya pada Postgres, dan `TEST_OPENFGA_URL` untuk memeriksa terhadap OpenFGA
  sungguhan.
- **Ujung ke ujung:** `make e2e-obslog` berjalan terhadap demo, dengan proses masuk sungguhan.
- **Di kluster:** `deploy/k8s/base/obslog`. Sebuah Job migrasi berjalan lebih dulu, lalu dua replika berjalan dengan
  `OBSLOG_MIGRATE=check`. Rahasianya adalah `obslog-database` dan `obslog-service-token`, yaitu token layanan IAM
  untuk `service:obslog` yang disimpan di OpenBao pada `platform/obslog-service-token`. Berikan kepadanya peran viewer
  pada platform dan pada katalog utama, agar dapat membaca data laporan, dan peran operator pada platform, agar dapat
  membuat dan mengirim siaran.
