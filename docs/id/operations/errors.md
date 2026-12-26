<!-- Translated from ../../operations/errors.md version b1c83a2c92d9 -->

# Kode galat

Arti setiap kode galat, mengapa terjadi, dan apa yang harus dilakukan. Konsol menampilkan penjelasan yang sama di bawah
galat, beserta kode dan ID permintaannya.

Halaman ini dihasilkan dari [contracts/errors.yaml](../../../contracts/errors.yaml): ubah katalognya, lalu jalankan
`go run ./platform/tools/contractgen` dari akar repositori.

## Bentuk galat

Layanan alarm, penerbangan, siaran, gas, lahar, buku catatan, dan perencana menjawab setiap permintaan yang ditolak
dengan objek JSON yang sama:

```json
{
  "error": "two-person rule: the report's author cannot sign it",
  "code": "obslog.two_person_rule",
  "request_id": "9f2c41d07be3a856"
}
```

| Isian | Arti |
| --- | --- |
| `error` | Apa yang salah dengan permintaan ini, untuk dibaca orang. Kalimatnya dapat berubah. |
| `code` | Jenis galat, dari tabel di bawah. Program berpegang pada kode ini; status HTTP-nya selalu sama. |
| `request_id` | Permintaan itu, sebagaimana dicatat di log. Header X-Request-Id memuat nilai yang sama. |
| `field` | Isian atau parameter yang salah, jika hanya satu. |
| `details` | Fakta tambahan untuk program, misalnya `existing_id`. Hanya sebagian kode memilikinya. |

Status 400 berarti ada kesalahan dalam permintaan, 403 sesuatu yang tidak boleh dilakukan orang ini, 409 aturan atau
keadaan sekarang yang melarangnya, dan 5xx gangguan di pihak platform.

## Mencari galat di log

Setiap balasan membawa ID permintaan, dan setiap layanan menuliskannya sebagai `request_id` di lognya. Cari
ID itu di aplikasi Log, atau di kluster dengan `kubectl logs deploy/<layanan> | grep <id permintaan>`.
Penyebab galat 5xx hanya ada di sana: balasan tidak pernah memuatnya.

## Kode bersama

| Kode | Status | Penyebab | Yang harus dilakukan |
| --- | --- | --- | --- |
| `already_exists` | 409 | Sudah ada yang memakai nama, kode, alamat, atau id yang sama. | Gunakan yang sudah ada, atau pilih nama lain. |
| `authorization_unavailable` | 503 | Layanan yang menentukan siapa boleh melakukan apa tidak dapat dijangkau, sehingga permintaan ditolak demi keamanan. | Coba lagi sebentar lagi. Jika berulang, administrator perlu memeriksa OpenFGA. Permintaan yang sama dapat berhasil nanti. |
| `body_too_large` | 413 | Isi permintaan lebih besar daripada yang diterima operasi ini. | Kirim lebih sedikit sekaligus, misalnya lebih sedikit baris atau gambar yang lebih kecil. |
| `edit_conflict` | 409 | Orang lain menyimpan perubahan setelah Anda membukanya. | Muat ulang untuk melihat perubahan itu, lalu ulangi perubahan Anda. |
| `field_required` | 400 | Isian atau parameter wajib tidak ada atau kosong. field menyebut namanya. | Lengkapi isian itu, lalu kirim lagi. |
| `internal` | 500 | Layanan gagal dengan cara yang tidak diduga. Rinciannya ada di log, tidak pernah dalam balasan. | Coba lagi. Jika berulang, berikan ID permintaan kepada administrator untuk dicari di log. Permintaan yang sama dapat berhasil nanti. |
| `invalid_body` | 400 | Isi permintaan bukan objek JSON, atau terputus di jalan. | Kirim satu objek JSON. Jika program yang mengirimnya, periksa Content-Type dan Content-Encoding-nya. |
| `invalid_field` | 400 | Satu isian atau parameter salah jenisnya, atau nilainya di luar yang diperbolehkan. field menyebut namanya. | Perbaiki isian itu, lalu kirim lagi. |
| `invalid_request` | 400 | Nilai-nilainya tidak saling cocok, atau ada isi permintaan yang tidak diperbolehkan. | Perbaiki yang disebut dalam pesan, lalu kirim lagi. |
| `method_not_allowed` | 405 | Alamatnya ada, tetapi tidak untuk metode HTTP ini. Header Allow memuat metode yang diterima. | Gunakan salah satu metode dalam Allow. |
| `mfa_required` | 403 | Tindakan penting memerlukan faktor kedua yang dikonfirmasi dalam sepuluh menit terakhir. | Konfirmasi dengan passkey atau aplikasi autentikator, lalu ulangi tindakannya. details.max_age memuat batasnya dalam detik. |
| `not_found` | 404 | Yang disebut permintaan ini tidak ada. Mungkin sudah dihapus, atau id-nya salah. | Muat ulang daftarnya dan buka dari sana. |
| `permission_denied` | 403 | Akun ini tidak memiliki izin yang diperlukan. | Minta peran yang mencakup izin itu kepada administrator. |
| `route_not_found` | 404 | Layanan tidak memiliki alamat itu. Pemanggil dan layanan mungkin berbeda rilis. | Cocokkan alamatnya dengan referensi API, dan pastikan keduanya menjalankan rilis yang sama. |
| `storage_unavailable` | 503 | Layanan tidak dapat menjangkau basis datanya. Tidak ada yang berubah. | Coba lagi sebentar lagi. Jika berulang, administrator perlu memeriksa PostgreSQL dan log layanan. Permintaan yang sama dapat berhasil nanti. |
| `unauthenticated` | 401 | Permintaan tidak membawa token, atau tokennya kedaluwarsa atau dicabut. | Masuk kembali. Program memerlukan token baru dari IAM. |
| `unsupported_encoding` | 415 | Isi permintaan dimampatkan dengan cara yang tidak dibaca platform. | Kirim dengan Content-Encoding gzip, atau tanpa pemampatan. |

## Alarm

| Kode | Status | Penyebab | Yang harus dilakukan |
| --- | --- | --- | --- |
| `alarms.criteria_not_configured` | 503 | Layanan alarm berjalan tanpa pengaturan yang diperlukan kriteria. | Administrator perlu memeriksa konfigurasi layanan dan log saat dimulai. |
| `alarms.drill_blocked` | 409 | Latihan lain sedang berjalan, atau ada alarm kritis yang terbuka. Latihan tidak pernah bersaing dengan alarm sungguhan. | Mulai latihan setelah alarm atau latihan itu selesai. Permintaan yang sama dapat berhasil nanti. |
| `alarms.drill_ended` | 409 | Latihan sudah diakui, dihentikan, atau gagal. | Baca hasilnya di daftar latihan, atau mulai yang baru. |
| `alarms.drill_not_shelvable` | 409 | Latihan mengukur seberapa cepat seseorang menjawab, sehingga tidak dapat ditunda. | Akui latihan itu seperti alarm sungguhan. |
| `alarms.not_a_person` | 403 | Kotak masuk milik seseorang, sedangkan token ini milik layanan atau perangkat. | Panggil dengan token seseorang. |
| `alarms.team_in_use` | 409 | Sebuah aturan alarm mengirim alarmnya ke tim ini dan akan kehilangan tujuannya. | Arahkan aturan yang disebut dalam pesan ke tim lain, lalu hapus tim ini. |
| `alarms.wrong_state` | 409 | Keadaan alarm tidak lagi mengizinkan tindakan ini, sering kali karena orang lain sudah menanganinya. | Muat ulang alarm untuk melihat siapa melakukan apa, lalu bertindak sesuai keadaannya sekarang. |

## Pemberitahuan penerbangan

| Kode | Status | Penyebab | Yang harus dilakukan |
| --- | --- | --- | --- |
| `aviation.already_corrected` | 409 | Pemberitahuan lain sudah mengoreksi yang ini. | Koreksi pemberitahuan terbaru yang disebut dalam pesan. |
| `aviation.another_awaiting_approval` | 409 | Setiap gunung hanya memiliki satu pemberitahuan yang menunggu persetujuan, agar nomornya berurutan. | Mintakan persetujuan atau pengembalian untuk pemberitahuan yang menunggu, lalu ajukan yang ini. Permintaan yang sama dapat berhasil nanti. |
| `aviation.approval_off` | 409 | Aturan dua orang tidak aktif, sehingga tidak ada persetujuan yang dituju. | Kirim pemberitahuan langsung, atau aktifkan aturannya di pengaturan. |
| `aviation.approval_required` | 409 | Aturan dua orang aktif, sehingga pemberitahuan tidak dapat dikirim oleh satu orang saja. | Ajukan pemberitahuan; orang lain menyetujuinya, dan persetujuan itu mengirimkannya. |
| `aviation.incomplete` | 409 | Pemberitahuan melanggar satu atau beberapa aturan format. Pesan menyebut masing-masing. | Perbaiki isian yang ditandai, lalu ajukan atau kirim lagi. |
| `aviation.no_recipients` | 409 | Tidak ada yang akan menerima pemberitahuan: tidak ada penerima aktif. | Tambahkan atau aktifkan penerima di pengaturan, lalu kirim. |
| `aviation.not_awaiting_approval` | 409 | Pemberitahuan ini tidak sedang menunggu keputusan. Mungkin sudah diputuskan orang lain, atau penulisnya belum mengajukannya. | Muat ulang pemberitahuan dan baca riwayatnya. |
| `aviation.not_draft` | 409 | Pemberitahuan tidak berubah lagi setelah diajukan atau dikirim, agar yang disetujui sama dengan yang diterima pihak penerbangan. | Kembalikan pemberitahuan yang diajukan kepada penulisnya untuk diubah. Koreksi yang sudah terkirim dengan pemberitahuan baru. |
| `aviation.not_sent` | 409 | Hanya pemberitahuan terkirim yang dapat dikoreksi atau dikirim ulang. | Sunting drafnya, atau kirim dahulu. |
| `aviation.nothing_to_retry` | 409 | Setiap pengiriman sudah berhasil atau masih berjalan. | Tidak perlu tindakan. Muat ulang pemberitahuan untuk melihat tiap pengiriman. |
| `aviation.observation_in_use` | 409 | Sebuah pemberitahuan mengutip pengamatan ini sebagai buktinya. | Biarkan tersimpan. Jika keliru, catat pengamatan baru dan koreksi pemberitahuannya. |
| `aviation.two_person_rule` | 403 | Orang yang mengajukan pemberitahuan tidak boleh sekaligus meninjaunya. | Minta orang lain yang berhak menyetujui pemberitahuan. |

## Siaran

| Kode | Status | Penyebab | Yang harus dilakukan |
| --- | --- | --- | --- |
| `broadcast.already_sent` | 409 | Siaran sudah dikirim atau dijadwalkan, dan disimpan sebagai catatan apa yang disampaikan kepada orang. | Batalkan jika masih terjadwal, atau tulis siaran baru. |
| `broadcast.approval_not_needed` | 409 | Siaran dengan prioritas ini dikirim tanpa persetujuan. | Kirim langsung. |
| `broadcast.approval_required` | 409 | Siaran dengan prioritas ini memerlukan persetujuan orang lain sebelum dikirim. | Ajukan siaran, lalu minta orang lain menyetujuinya. |
| `broadcast.bad_signature` | 401 | Tanda tangan panggilan balik tidak cocok dengan rahasia kanal. Mungkin bukan dari penyedia. | Pastikan rahasia di sini sama dengan yang ada di penyedia. Jika sama, anggap panggilan itu berbahaya. |
| `broadcast.callbacks_disabled` | 404 | Penyedia memanggil balik, tetapi panggilan balik untuk kanal itu belum disiapkan. | Sambungkan kanal dan pasang rahasia panggilan baliknya, atau hapus alamatnya di penyedia. |
| `broadcast.channel_not_connected` | 409 | Kanal ini tidak memiliki sambungan yang berfungsi ke penyedianya. | Sambungkan kanal di pengaturan Broadcast, lalu kirim pesan uji kepada diri sendiri. |
| `broadcast.group_in_use` | 409 | Aturan sebuah segmen memakai grup ini. | Ubah aturan segmen itu dahulu, lalu hapus grupnya. |
| `broadcast.no_matching_contact` | 409 | Tidak seorang pun yang disebut memiliki kontak di Broadcast, sehingga tidak ada yang diberi tahu. | Tambahkan petugas jaga sebagai kontak, dengan alamat email yang sama dengan akunnya. |
| `broadcast.not_ready` | 409 | Satu atau beberapa pemeriksaan pengiriman gagal, misalnya terjemahan belum ada atau penerima kosong. Pesan menyebut masing-masing. | Buka langkah tinjauan, perbaiki yang ditandai, lalu kirim lagi. |
| `broadcast.nothing_to_retry` | 409 | Tidak ada pesan gagal yang dapat dikirim ulang: tidak ada yang gagal, atau kegagalannya permanen, misalnya nomor yang salah. | Buka daftar penerima untuk melihat tiap kegagalan, lalu perbaiki kontaknya. |
| `broadcast.secrets_not_configured` | 409 | Layanan tidak memiliki kunci enkripsi, sehingga menolak menyimpan kata sandi atau token. | Berikan rujukan ke rahasia itu (ref:env:BROADCAST_NAMA atau ref:file:NAMA), atau minta administrator memasang kuncinya. |
| `broadcast.template_in_use` | 409 | Siaran yang belum dikirim memakai templat ini. | Kirim atau hapus siaran itu, atau pilihkan templat lain, lalu hapus templat ini. |
| `broadcast.template_wrong_state` | 409 | Templat tidak berada pada tahap tinjauan yang mengizinkan tindakan ini. | Muat ulang templat. Templat yang sedang ditinjau menunggu keputusan sebelum dapat diubah. |
| `broadcast.two_person_rule` | 403 | Orang yang menulis atau mengajukan ini tidak boleh sekaligus menyetujuinya. | Minta orang lain yang berhak menyetujui. |
| `broadcast.verification_failed` | 403 | Pemeriksaan alamat panggilan balik oleh WhatsApp memakai token verifikasi yang berbeda dari yang dipasang di sini. | Salin token verifikasi dari pengaturan kanal ke penyedia, lalu verifikasi lagi. |
| `broadcast.whatsapp_refused` | 502 | WhatsApp tidak menerima templat ini. Pesan memuat alasannya jika diberikan. | Sesuaikan teks dengan aturan templat WhatsApp, atau coba lagi jika WhatsApp tidak dapat dijangkau. |
| `broadcast.wrong_state` | 409 | Keadaan siaran tidak mengizinkan tindakan ini, sering kali karena orang lain sudah bertindak. | Muat ulang siaran dan bertindak sesuai keadaannya sekarang. |

## Gas

| Kode | Status | Penyebab | Yang harus dilakukan |
| --- | --- | --- | --- |
| `gas.has_samples` | 409 | Ada sampel yang terkait dan akan kehilangan tempatnya. | Pindahkan atau hapus sampelnya dahulu. |
| `gas.import_has_errors` | 409 | Beberapa baris berkas tidak dapat dibaca, dan impor menyimpan semuanya atau tidak sama sekali. | Perbaiki baris yang tercantum di pratinjau, lalu impor lagi. |
| `gas.instrument_inactive` | 409 | Instrumen ini dinonaktifkan, sehingga tidak menerima pengukuran. | Aktifkan di pengaturan jika sudah mengukur kembali. |
| `gas.results_exist` | 409 | Sampel sudah memiliki hasil, dan hasil itu tidak diganti diam-diam. | Kirim hasil baru sebagai koreksi beserta alasannya. |
| `gas.sample_on_record` | 409 | Sampel yang sudah dianalisis tetap tercatat karena hasilnya dipakai dalam tren. | Biarkan tersimpan. Koreksi hasilnya jika keliru. |
| `gas.sample_wrong_state` | 409 | Sampel berada pada tahap lain dalam perjalanannya dari lapangan ke laboratorium. | Muat ulang sampel dan catat tahap berikutnya. |

## Lahar

| Kode | Status | Penyebab | Yang harus dilakukan |
| --- | --- | --- | --- |
| `lahar.already_reviewed` | 409 | Deteksi aliran ini sudah dikonfirmasi, ditolak, atau dicatat orang lain. | Muat ulang daftar deteksi dan buka catatan laharnya, jika ada. |
| `lahar.has_history` | 409 | Ada catatan lahar atau deteksi aliran yang terkait, dan riwayatnya harus tetap tersimpan. | Nonaktifkan, jangan dihapus. |
| `lahar.nothing_to_acknowledge` | 409 | Sungai dalam keadaan normal, atau alarmnya sudah diakui orang lain. | Muat ulang sungai untuk melihat keadaannya dan siapa yang mengakuinya. |

## Buku catatan

| Kode | Status | Penyebab | Yang harus dilakukan |
| --- | --- | --- | --- |
| `obslog.already_corrected` | 409 | Laporan ini sudah memiliki koreksi. details.existing_id menyebut id-nya jika permintaan meminta koreksi baru. | Buka koreksi itu dan kerjakan di sana. |
| `obslog.already_published` | 409 | Laporan sudah dikirim kepada pembacanya. | Ulangi pengirimannya jika ada yang belum menerima. Untuk isi yang lain, koreksi laporannya. |
| `obslog.board_not_yours` | 403 | Hanya pemilik papan atau peninjau yang boleh mengubahnya. | Simpan salinannya, yang bebas Anda ubah. |
| `obslog.no_broadcast_groups` | 409 | Belum ada grup Broadcast yang dipilih untuk menerima laporan gunung ini. | Pilih grupnya di pengaturan buku catatan, lalu terbitkan lagi. |
| `obslog.not_draft` | 409 | Laporan tidak berubah lagi setelah diajukan atau ditandatangani. | Kembalikan laporan yang diajukan kepada penulisnya untuk diubah. Koreksi yang sudah ditandatangani. |
| `obslog.not_published` | 409 | Tidak ada pengiriman yang dapat diulang: laporan belum diterbitkan. | Terbitkan laporan dahulu. |
| `obslog.not_signed` | 409 | Hanya laporan yang sudah ditandatangani yang dapat dikoreksi atau diterbitkan. | Sunting drafnya, atau mintakan tanda tangan dahulu. |
| `obslog.not_submitted` | 409 | Hanya laporan yang diajukan yang dapat ditandatangani atau dikembalikan. Mungkin sudah dilakukan orang lain. | Muat ulang laporan dan baca riwayatnya. |
| `obslog.nothing_to_retry` | 409 | Pengiriman sudah berhasil atau masih berjalan. | Tidak perlu tindakan. Muat ulang laporan untuk melihat pengirimannya. |
| `obslog.period_not_ended` | 409 | Laporan mencakup periode yang masih berjalan, sehingga datanya masih dapat berubah. | Tanda tangani setelah periodenya berakhir. Permintaan yang sama dapat berhasil nanti. |
| `obslog.post_has_entries` | 409 | Ada catatan yang ditulis dari pos pengamatan ini dan merujuk kepadanya. | Nonaktifkan pos ini, dan tambahkan pos baru jika lokasinya berpindah. |
| `obslog.post_inactive` | 409 | Pos pengamatan ini dinonaktifkan. | Pilih pos lain, atau aktifkan pos ini di pengaturan. |
| `obslog.report_exists` | 409 | Gunung ini sudah memiliki laporan sejenis untuk periode ini. details.existing_id menyebut id-nya. | Buka laporan itu. Jika sudah ditandatangani dan keliru, buat koreksinya. |
| `obslog.report_incomplete` | 409 | Ada bagian laporan yang wajib ditulis atau dikonfirmasi tetapi belum selesai. Pesan menyebut bagiannya. | Lengkapi bagian itu, atau lewati jika templat mengizinkan, lalu ajukan lagi. |
| `obslog.shift_empty` | 409 | Tidak ada catatan pada giliran ini, sehingga tidak ada yang ditandatangani. | Tulis setidaknya satu catatan, walaupun hanya bahwa tidak ada yang teramati. |
| `obslog.shift_not_started` | 409 | Giliran jaga ini belum dimulai. | Tanda tangani setelah dimulai dan memiliki catatan. Permintaan yang sama dapat berhasil nanti. |
| `obslog.shift_signed` | 409 | Giliran jaga yang sudah ditandatangani tertutup: catatannya menjadi arsip dan tidak berubah lagi. | Tulis catatan baru pada giliran sekarang yang menjelaskan kekeliruannya. |
| `obslog.two_person_rule` | 403 | Orang yang menulis laporan tidak boleh sekaligus menandatanganinya. | Minta peninjau lain untuk menandatanganinya. |

## Perencana

| Kode | Status | Penyebab | Yang harus dilakukan |
| --- | --- | --- | --- |
| `planner.dependency_cycle` | 409 | Tugas-tugas itu akan saling menunggu sehingga tidak satu pun dapat dimulai. | Hapus salah satu ketergantungan dalam lingkaran itu. |
| `planner.open_task_exists` | 409 | Jadwal ini memiliki tugas yang belum selesai, dan hanya boleh satu pada satu waktu. | Selesaikan atau batalkan tugas itu dahulu. |
| `planner.open_tasks` | 409 | Masih ada tugas dalam rencana, atau subtugas dari tugas ini, yang belum selesai. | Selesaikan atau batalkan. Rencana juga dapat tetap diselesaikan. |
| `planner.plan_closed` | 409 | Rencana ini sudah selesai atau dibatalkan. | Buka kembali rencananya, lalu lakukan perubahan. |
| `planner.plan_incomplete` | 409 | Rencana memerlukan tujuan dan ketua sebelum dapat ditinjau. | Lengkapi yang disebut dalam pesan, lalu ajukan. |
| `planner.plan_wrong_state` | 409 | Tahap rencana ini tidak mengizinkan tindakan tersebut, sering kali karena orang lain sudah melanjutkannya. | Muat ulang rencana dan bertindak sesuai tahapnya sekarang. |
| `planner.registry_unavailable` | 503 | Registri tidak dapat dijangkau, sehingga stasiun, tempat, dan peralatan yang disebut tidak dapat diperiksa. | Coba lagi sebentar lagi. Jika berulang, administrator perlu memeriksa layanan registri. Permintaan yang sama dapat berhasil nanti. |
| `planner.task_blocked` | 409 | Tugas ini menunggu tugas lain yang belum selesai. Pesan menyebut tugasnya. | Selesaikan tugas itu dahulu, atau hapus ketergantungannya. |
| `planner.two_person_rule` | 403 | Orang yang mengajukan rencana tidak boleh sekaligus menyetujuinya. | Minta peninjau lain untuk menyetujuinya. |
