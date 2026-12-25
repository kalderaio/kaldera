<!-- Translated from ../../duty/aviation.md version 1dfa90c9151a -->

# Penerbangan

Aplikasi Penerbangan menulis dan mengirim Volcano Observatory Notice for Aviation (VONA). VONA memberi tahu pusat
kendali wilayah udara (ACC), kantor pengawasan meteorologi (MWO), dan pusat peringatan abu vulkanik (VAAC) tentang
kode warna penerbangan sebuah gunung api dan awan abunya. Aplikasi konsolnya adalah `console/apps/aviation`.
Layanannya adalah `platform/cmd/aviation` dengan kode di `platform/internal/aviation`, dan kontraknya
`contracts/openapi/aviation.yaml`.

## Yang disimpan

| Hal | Penjelasan |
|---|---|
| Notis | Kolom-kolom VONA dari templat ICAO PANS-MET: gunung api, posisi, wilayah, ketinggian sumber, kode warna, aktivitas, waktu mulai, durasi, tinggi awan abu, sumber data tinggi, pergerakan, keterangan, dan notis berikutnya. Notis bergerak draf → menunggu persetujuan → terkirim. |
| Pengiriman | Satu untuk setiap penerima notis yang terkirim: email melalui Broadcast, atau AFTN. Masing-masing memiliki status (tertunda, terkirim, gagal) dan peristiwanya. |
| Pengamatan | Pengamatan abu atau kepulan: waktu, sumber (visual, kamera, pilot, satelit, radar), tinggi di atas permukaan laut atau di atas lubang letusan, warna, arah hanyut, dan bingkai kamera. |
| Penerima | Siapa yang menerima notis: alamat email atau alamat AFTN, dengan peran (ACC, MWO, VAAC, lainnya). |
| Pengaturan | Nama dan blok kontak observatorium, satuan, kelanjutan nomor dari sistem sebelumnya, kebijakan penerbitan ulang, aturan dua orang, prioritas Broadcast, dan gateway AFTN. |
| Riwayat | Setiap langkah setiap notis, yang terbaru paling akhir, tidak pernah diubah. |

## Notis

Teks yang dikirim disusun oleh layanan (konsol menampilkan pratinjaunya dengan aturan yang sama) dari templat
PANS-MET: huruf besar, kumpulan karakter AFTN, tinggi dibulatkan sesuai permintaan ICAO (ke 100 m, 1000 ft, atau 1
km). Grup tanggal-waktu dan nomornya ditetapkan ketika notis diajukan, atau dikirim langsung. Nomor berurutan per
gunung api dan per tahun (`2026/7`), dengan kelanjutan opsional dari nomor sistem sebelumnya untuk notis pertama dalam
setahun. Notis latihan dan uji (`STATUS: EXER` atau `TEST`) dinomori tersendiri dan tidak mengubah kode warna.

Kode warna sebuah notis menjadi kode warna gunung api setelah notis itu dikirim. Halaman ringkasan menunjukkan kapan
notis berikutnya jatuh tempo:
- batas minimum ICAO, secara bawaan: setiap 14 hari pada YELLOW, 7 hari pada ORANGE, 24 jam pada RED;
- secara opsional lebih sering selama erupsi berlangsung;
- lebih cepat, jika notis terakhir menyebut waktu dengan `WILL BE ISSUED BY`.

## Notis yang terkirim tidak dapat diubah

Notis yang terkirim dibekukan di basis data, bukan hanya di API:
- sebuah trigger menolak setiap UPDATE atau DELETE pada baris notis yang statusnya `sent` (SQLSTATE 55000), dan sebuah
  CHECK menjaga nomor dan teks baris yang terkirim;
- tabel riwayat menolak setiap UPDATE dan DELETE;
- indeks unik hanya mengizinkan satu nomor per gunung api dan tahun, satu notis yang menunggu persetujuan per gunung
  api, dan satu koreksi terkirim per notis.

Koreksi adalah notis baru yang menyebut notis yang dikoreksinya, dengan nomornya sendiri. Siapa yang mengoreksi sebuah
notis, jumlah pengiriman, dan riwayat dibaca di samping baris itu, tidak pernah ditulis ke dalamnya.

## Aturan dua orang

Jika aturan ini aktif (bawaan), seorang analis menulis dan mengajukan notis, lalu seorang peninjau yang tidak
mengajukannya menyetujuinya, yang sekaligus mengirimkannya, atau mengembalikannya dengan komentar. Jika aturan ini
nonaktif, peninjau mengirim draf secara langsung.

## Pengiriman

Email dikirim melalui Broadcast. Layanan ini, sebagai `service:aviation`, mencari atau membuat kontak Broadcast,
membuat siaran yang isinya persis teks notis (dengan muatan CAP), lalu mengajukannya. Orang yang menyetujui notis
kemudian menyetujui siaran itu dengan tokennya sendiri, sehingga aturan dua orang milik Broadcast sendiri tetap
terpenuhi: Broadcast melihat `service:aviation` mengajukan dan orang itu menyetujui. Jika Broadcast menolak
persetujuan itu, pengiriman email tetap tertunda (`broadcast_approval`) dan dapat dicoba ulang. Status pengiriman
dibaca kembali dari Broadcast.

AFTN masih berupa stub: jika gateway aktif, pengiriman AFTN ditandai terkirim (`gateway_stub`); jika nonaktif, gagal
(`aftn_disabled`). Lokasi yang terisolasi dari jaringan luar menghubungkan gateway sungguhan (terminal AFTN atau AMHS
milik penyelenggara layanan navigasi penerbangan) sebagai gantinya.

## Siapa boleh melakukan apa

Izin berada pada platform (bagian `aviation.*` di `contracts/authz/permissions.yaml`):
- pembaca membaca notis, pengiriman, dan pengamatan;
- analis menulis, mengajukan, dan mengoreksi notis;
- analis dan operator mencatat pengamatan;
- peninjau menyetujui, mengembalikan, dan mengirim, serta mencoba ulang pengiriman;
- pemilik mengubah pengaturan dan penerima.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` membuat basis data, menerbitkan token layanan, menjalankan
  `aviation seed` (notis contoh untuk gunung api pertama di registri; idempoten), dan memulai layanan di :8117.
- **Pengujian:** `go test ./internal/aviation/` berjalan pada penyimpanan di memori yang menerapkan aturan yang sama.
  Isi `TEST_POSTGRES_URL` untuk menjalankannya pada Postgres, dan `TEST_OPENFGA_URL` untuk memeriksa terhadap OpenFGA
  sungguhan.
- **Ujung ke ujung:** `make e2e-aviation` berjalan terhadap demo, dengan proses masuk sungguhan, dan memakai notis
  TEST.
- **Di kluster:** `deploy/k8s/base/aviation`. Sebuah Job migrasi berjalan lebih dulu, lalu dua replika berjalan dengan
  `AVIATION_MIGRATE=check`. Rahasianya adalah `aviation-database` dan `aviation-service-token`, yaitu token layanan
  IAM untuk `service:aviation` yang disimpan di OpenBao pada `platform/aviation-service-token`. Berikan peran operator
  pada platform kepadanya, agar dapat membuat dan mengajukan siaran.

Setiap perubahan diserialkan oleh satu advisory lock Postgres, karena penomoran dan aturan satu notis tertunda
mencakup beberapa notis.
