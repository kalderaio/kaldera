<!-- Translated from ../../duty/eruption.md version 44c08c6802c2 -->

# Halaman erupsi

Satu layar bagi petugas jaga saat gunung api erupsi: apa yang terjadi, apa yang harus ditangani, datanya, serta apa
yang sudah dilihat, diputuskan, dan dikirim. Alamatnya `/eruption` di konsol. Halaman ini juga ada saat tenang, dengan
data yang sama, sehingga tidak ada yang baru mengenalnya ketika erupsi terjadi. Aplikasinya `console/apps/eruption`;
catatan erupsi disimpan oleh layanan peristiwa (`platform/internal/events/eruptions*.go`, kontrak
`contracts/openapi/events.yaml`).

## Menyatakan erupsi

Petugas jaga yang menyatakan bahwa erupsi sudah dimulai atau berakhir. Tidak ada bagian platform yang melakukannya
sendiri, dan aplikasi serta akun layanan ditolak.

- **Pertanyaan.** Peringatan aktivitas kritis yang sedang aktif, atau yang mulai dalam 12 jam terakhir, membuat halaman
  bertanya "Apakah erupsi sudah dimulai?". Jawab dengan "Nyatakan erupsi" atau "Bukan erupsi". Pertanyaan itu tidak
  muncul lagi untuk peringatan tersebut.
- **Menyatakan** memerlukan waktu mulainya, dalam zona waktu gunung api, dan dapat disertai catatan. Tindakan ini tidak
  mengubah tingkat aktivitas dan tidak mengirim apa pun: lakukan keduanya dari tombol di bagian atas.
- **Mengakhiri dan mengoreksi.** Waktunya dapat dikoreksi kemudian, dan erupsi yang sudah diakhiri dapat dilanjutkan
  lagi. Rentang waktu erupsi pada satu gunung api tidak boleh bertumpang tindih.
- **Menarik pernyataan** hanya untuk erupsi yang dinyatakan keliru. Alasannya wajib diisi. Catatannya tetap ada,
  ditandai ditarik.

Setiap langkah disimpan beserta waktu dan nama pelakunya. Jika dua orang mengubah catatan bersamaan, orang kedua diberi
tahu dan tidak ada yang tertimpa.

## Isi halaman

| Bagian | Sumbernya |
|---|---|
| Tingkat aktivitas, warna penerbangan, tinggi abu | Tingkat yang diterbitkan, Penerbangan, dan tinggi kolom terbaru di Penerbangan atau log pengamatan |
| Perlu ditangani sekarang | Alarm yang belum diakui siapa pun, notifikasi penerbangan yang sudah waktunya, dan tingkat yang belum memiliki laporan terbit sejak erupsi dimulai |
| Kamera kawah | Kamera di tempat-tempat milik gunung api itu. Kamera yang tidak sedang mengalir dimulai dengan klik, karena menontonnya memakai tautan ke tempat itu |
| Stasiun | Jaringan, dengan kesehatan setiap stasiun, di atas [kawasan rawan bencana](../architecture/settings.md#kawasan-rawan-bencana) yang diterbitkan |
| Getaran tanah | Gelombang vertikal langsung dari dua stasiun terdekat yang sedang mengirim. Stasiun yang berhenti digantikan oleh stasiun berikutnya |
| 6 jam terakhir | RSAM stasiun terdekat yang mengirim, gempa per jam di katalog utama, dan tinggi kolom, pada satu sumbu waktu dengan tanda erupsi dan perubahan tingkat |
| Apa yang terjadi | Log pengamatan, alarm, notifikasi penerbangan, siaran, perubahan tingkat, catatan erupsi, dan baris yang ditambahkan di sini |
| Apakah layar ini dapat dipercaya? | Jumlah stasiun yang mengirim, umur data terbaru, kamera, dan siapa yang bertugas |

Waktu ditampilkan dalam zona waktu gunung api. Siaran tidak menyebut gunung api, sehingga daftar memuat siaran untuk
semua gunung api. Setiap sumber dibaca dengan hak pengguna sendiri. Sumber yang tidak menjawab, atau yang tidak boleh
dibaca, disebutkan di halaman. Jika catatan erupsi tidak dapat dibaca, halaman mengatakannya dan tidak pernah menulis
"Tidak ada erupsi".

## Di layar penuh

Di komputer, halaman ini memenuhi jendela: kolom-kolomnya berakhir sejajar, grafik memakai tinggi yang tersedia, dan
hanya daftarnya yang bergulir. Tombol di kanan atas menampilkannya di seluruh layar, lebih besar dan tanpa menu konsol,
untuk monitor di ruang jaga (`/eruption?wall=1`). Tampilan itu memuat stasiun ketiga dan hanya untuk dilihat: tidak ada
tombol untuk menyatakan erupsi, mengakui alarm, atau menulis, karena siapa pun yang lewat dapat menekannya. Beri monitor
itu akun sendiri dengan peran viewer. Siaran memerlukan peran operator dan posisi stasiun yang tepat memerlukan hak
tersendiri; tanpa keduanya, halaman menyebut siaran sebagai tidak tersedia dan sebagian stasiun mungkin tidak tampak di
peta. Tautan untuk keluar ada di kanan atas.

## Baris dalam daftar

"Apa yang Anda lihat atau putuskan?" menambahkan satu baris hingga 500 karakter, ditandai dilihat atau diputuskan,
beserta nama pelakunya. Baris tidak dapat diubah atau dihapus: untuk mengoreksinya, tambahkan baris lain. Pengamatan
lengkap, dengan cuaca dan jarak pandang, ditulis di [log pengamatan](obslog.md) dan muncul di daftar yang sama.

## Siapa boleh melakukan apa

| Izin (katalog utama) | Peran | Mengizinkan |
|---|---|---|
| `events.eruptions.read` | viewer | Membaca catatan, baris, dan pertanyaan |
| `events.eruptions.declare` | analyst | Menyatakan, mengakhiri, mengoreksi, menarik, dan menjawab pertanyaan |
| `events.eruptions.note` | analyst | Menambahkan baris |

## Yang tidak dilakukan

Kawasan rawan bencana adalah peta perencanaan: halaman ini tidak meramalkan ke mana aliran akan bergerak. Posisi orang
di lapangan tidak ditampilkan. Catatan ini tidak diterbitkan ke Kafka;
program lain membacanya dari API atau aliran perubahan (`eruption` dan `eruption-note` pada `GET /v1/events/stream`).
