<!-- Translated from ../../duty/planner.md version 37c97c5c64ad -->

# Perencana

Perencana menyimpan pekerjaan observatorium: tugas sehari-hari, rencana survei lapangan beserta persetujuan dan
halaman-halamannya, serta pemeliharaan berkala untuk stasiun, pos, dan peralatan di registri. Aplikasi konsolnya
adalah `console/apps/planner`. Layanannya adalah `platform/cmd/planner` dengan kode di `platform/internal/planner`,
dan kontraknya `contracts/openapi/planner.yaml`.

## Yang disimpan

| Hal | Penjelasan |
|---|---|
| Tugas | Pekerjaan dengan status, prioritas, orang, tanggal, daftar periksa, tautan, komentar, catatan waktu, dan aktivitas. Tugas dapat menjadi bagian dari rencana, jadwal, atau tugas induk, menunggu tugas lain (dalam rencana mana pun), dan berulang. |
| Rencana survei | Kampanye yang bergerak draf → diajukan → disetujui → berjalan → selesai. Orang yang mengajukan rencana tidak dapat menyetujuinya. Persetujuan menetapkan tanggal rencana dasar, sehingga pergeseran terlihat. |
| Halaman | Halaman Markdown milik sebuah rencana, misalnya taklimat, catatan lapangan, atau laporan. Setiap penyimpanan mempertahankan versi sebelumnya, dan penyimpanan dari versi yang sudah usang ditolak. |
| Jadwal | Pemeliharaan berkala di satu tempat dalam registri, dan secara opsional untuk satu aset atau instrumen di sana. |
| Templat tugas | Jenis, prioritas, daftar periksa, perkiraan, dan pengulangan untuk memulai sebuah tugas. |
| Tampilan | Saringan tugas yang disimpan. Sebuah tampilan bersifat pribadi, atau dibagikan kepada semua orang. |
| Notifikasi | Penugasan, sebutan, komentar, dan keputusan rencana. |
| Aktivitas | Setiap perubahan, dari yang terbaru. |

## Memakai konsol

**Hari ini** menampilkan setiap pekerjaan Anda satu kali, menurut urgensinya: terlambat, tenggat hari ini, dikerjakan,
terhambat, dan 7 hari ke depan. Di sampingnya ada hal yang ditunggu orang lain dari Anda, minggu Anda beserta bebannya,
pemeliharaan yang jatuh tempo, dan rencana yang aktif.

**Tugas** memiliki empat tampilan untuk tugas yang sama: Daftar, Papan, Kalender, dan Lini masa. Keempatnya memakai satu
baris saringan yang sama, dan saringan itu tetap berlaku saat Anda berganti tampilan. "Saringan" membuka sisanya: orang,
stasiun, jenis, prioritas, tenggat, dan rencana. Sekumpulan saringan dapat disimpan sebagai tampilan.

- **Membuka tugas:** pada layar selebar 1024 px atau lebih, tugas terbuka di panel samping halaman, sehingga daftarnya
  tetap di tempat. Alamat halaman lalu menyebut tugas itu (`?task=`), sehingga tautannya dapat dibagikan. "Buka sebagai
  halaman" menampilkan tugas itu sendiri. Pada layar yang lebih kecil, tugas selalu terbuka sebagai halaman.
- **Mengubah statusnya:** klik ikon status di barisnya, atau seret kartunya di papan. Menandai tugas sebagai terhambat
  akan meminta alasannya.
- **Memindahkan tenggatnya:** seret tugas ke hari lain di kalender, atau ubah tanggalnya di dalam tugas. Jika isi suatu
  hari tidak muat, "+N lagi" membuka minggu itu.
- **Melihat tanggal lain di lini masa:** gulir ke samping atau seret baris tanggal. Hari berlanjut melewati tugas ke dua
  arah, hingga sekitar dua tahun. "Hari ini" mengembalikan tampilan ke hari ini. Peta jalan dan lini masa rencana
  survei bekerja dengan cara yang sama; keduanya terbuka dengan seluruh periodenya terlihat jika muat.

| Tombol | Fungsinya |
|---|---|
| `N` | Menambah tugas |
| `J`, `K` | Membuka tugas berikutnya atau sebelumnya di samping halaman |
| `Esc` | Menutup tugas yang terbuka |
| `/` | Mencari, di tampilan tugas |
| `.` | Membuka palet perintah |

**Rencana survei** menampilkan rencana sebagai kartu, atau semuanya dalam satu lini masa di Peta jalan.

**Pemeliharaan** mendaftar jadwal dengan yang paling mendesak di urutan teratas. Angka di bagian atas menyaring menurut
keadaan, sedangkan kotak di samping daftar menunjukkan keadaan setiap stasiun dan menyaring menurut stasiun. "Catatan
ketepatan waktu" menunjukkan seberapa tepat waktu kunjungan yang lalu.

## Hubungan dengan registri

Tugas menyebut stasiun (dengan kode), tempat (id lokasi), dan peralatan (id aset atau instrumen). Sebuah jadwal berada
di satu tempat dan dapat mengenai satu peralatan di sana. Layanan memeriksa setiap rujukan terhadap dokumen jaringan
registri, yang dibaca dengan tokennya sendiri (`service:planner`, viewer pada platform). Layanan menolak rujukan yang
tidak dikenal registri (400). Layanan menolak aset yang tidak berada di tempat jadwal itu (400). Ketika registri tidak
dapat dijangkau, layanan menolak perubahannya (503), karena rujukan yang tidak dapat diperiksanya mungkin tidak
merujuk ke apa pun.

Ketika seseorang mencatat kunjungan, atau menyelesaikan tugas sebuah jadwal, layanan juga menambahkan entri
`maintenance` ke catatan registri:
- pada aset itu sendiri, jika pekerjaannya mengenai aset;
- jika tidak, pada tempatnya, dengan menyebut instrumennya di `concerns`.

Entri itu ditulis **sebagai orang yang mencatat kunjungan**: layanan meneruskan token orang itu. Registri memutuskan
apakah orang itu boleh menulis catatan di sana (`registry.records.write`, operator dari tempat itu), dan log
perubahannya yang dirantai dengan hash menyebut nama orang itu. Kunjungannya tetap tercatat di perencana, apa pun
hasilnya, dan `registry_status` pada kunjungan menyatakan apa yang terjadi: `recorded`, `forbidden`, `unavailable`,
`failed`, atau `skipped` (tidak ada tempat dalam registri, atau orang itu memilih untuk tidak menambahkannya).
Aplikasi Aset dan Stasiun menampilkan panel kecil Pemeliharaan (jatuh tempo berikutnya, terakhir dikerjakan, tugas
terbuka) kepada mereka yang memegang `planner.maintenance.list`.

## Siapa boleh melakukan apa

Izin berada pada platform (bagian `planner.*` di `contracts/authz/permissions.yaml`):
- pembaca membaca;
- analis dan operator sama-sama mengerjakan tugas, menulis halaman, dan mencatat kunjungan (relasi `contributor`);
- operator juga merencanakan, mengubah jadwal dan data orang, serta menghapus;
- peninjau menyetujui.

Pemanggilnya selalu orang yang disebut oleh token, dan tidak ada isi permintaan yang dapat mengubahnya. Orang yang
diberi tahu tentang rencana yang diajukan adalah pemegang `planner.plans.approve`. Mereka ditemukan dengan memeriksa,
di OpenFGA, orang-orang yang menurut IAM memiliki peran pada platform dan orang-orang dalam direktori.

## Orang

Direktori adalah profil setiap orang milik perencana sendiri: tim, jabatan, kapasitas mingguan, dan ketidakhadiran.
Orang masuk ke direktori ketika IAM mencantumkannya dengan peran pada platform (disinkronkan setiap
`PLANNER_JOBS_EVERY`), atau ketika pertama kali mengubah sesuatu.

## Pekerjaan berkala

Setiap `PLANNER_JOBS_EVERY` (bawaan 15 menit), layanan:
- membuka tugas untuk setiap jadwal yang memiliki `auto_open_days` dan sudah sedekat itu dengan jatuh temponya;
- menyinkronkan direktori orang dari IAM.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` membuat basis data, menerbitkan token perencana, menjalankan
  `planner seed` (idempoten: menambahkan yang belum ada dan mempertahankan yang sudah diubah orang), dan memulai
  layanan di :8112.
- **Pengujian:** `go test ./internal/planner/` berjalan pada penyimpanan di memori. Isi `TEST_POSTGRES_URL` untuk
  menjalankannya pada Postgres, dan `TEST_OPENFGA_URL` untuk memeriksa terhadap OpenFGA sungguhan.
- **Ujung ke ujung:** `make e2e-planner` berjalan terhadap demo, dengan proses masuk sungguhan.
- **Di kluster:** `deploy/k8s/base/planner`. Sebuah Job migrasi berjalan lebih dulu, lalu dua replika berjalan dengan
  `PLANNER_MIGRATE=check`. Rahasianya adalah `planner-database` dan `planner-service-token`, yaitu token layanan IAM
  untuk `service:planner` yang disimpan di OpenBao pada `platform/planner-service-token`. Berikan peran viewer pada
  platform kepadanya.

Setiap perubahan diserialkan oleh satu advisory lock Postgres, karena aturannya mencakup beberapa dokumen (siklus
ketergantungan, tugas terbuka milik sebuah jadwal). Jumlah perubahan di perencana kecil.
