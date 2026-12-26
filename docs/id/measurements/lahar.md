<!-- Translated from ../../measurements/lahar.md version 964c456f8249 -->

# Lahar & hujan

Lahar & hujan mengawasi hujan di daerah tangkapan sungai-sungai sebuah gunung api dan aliran di alur sungainya. Aplikasi
ini memunculkan alarm setiap sungai dan membantu memperingatkan desa, jembatan, dan lokasi tambang pasir di hilir
sebelum lahar tiba. Aplikasi konsolnya adalah `console/apps/lahar`. Layanannya adalah `platform/cmd/lahar` dengan kode
di `platform/internal/lahar`, dan kontraknya adalah `contracts/openapi/lahar.yaml`.

## Apa yang disimpan

| Hal | Penjelasan |
|---|---|
| Sungai | Garis alur yang digambar dari puncak ke bawah, poligon daerah tangkapannya, sektor yang dialirinya, volume endapan yang dapat terbawa kembali, ambangnya, dan pengaturan peringatannya (templat Broadcast, grup, wilayah). |
| Tempat | Desa, jembatan, lokasi tambang pasir, perlintasan jalan, atau sabo dam di sebuah sungai, pada jarak tertentu dari puncak, dengan jumlah penduduknya. |
| Penakar hujan | Penakar pada posisi dan elevasi tertentu yang melayani satu atau beberapa daerah tangkapan. Penakar dapat menyebutkan lokasi registri serta stasiun dan kanal telemetri. |
| Detektor | Acoustic flow monitor, kanal amplitudo seismik, atau sensor tinggi muka air di sebuah sungai, pada jarak tertentu dari puncak. Detektor dapat menyebutkan lokasi registri, stasiun dan kanal telemetri, dan sebuah kamera. |
| Pembacaan | Satu nilai dari penakar (hujan dalam mm per interval) atau detektor (amplitudo, atau tinggi muka air dalam cm) pada satu waktu. |
| Peristiwa aliran | Aliran yang ditemukan oleh pekerjaan deteksi: detektor yang melihatnya beserta awal dan puncaknya, kecepatan muka aliran, waktu tiba di tempat-tempat di bawahnya, dan tinjauannya (belum ditinjau, dikonfirmasi, ditolak). |
| Alarm | Pengakuan atas alarm sebuah sungai dan peringatan yang dicatat untuknya. Statusnya sendiri dihitung setiap kali dibaca. |
| Lahar | Catatan sebuah lahar: awal dan akhir, musim, deteksi asalnya, hujan sebelumnya, jangkauan dan volumenya, dampaknya, dan peringatan yang dikirim. |

## Alarm

Setiap sungai memiliki salah satu dari empat status, dari yang terburuk (normal jika tidak ada yang terpenuhi):
- **aliran** selama ada deteksi di sungai itu yang berumur kurang dari tiga jam dan tidak ditolak;
- **siaga** atau **waspada** ketika hujan di daerah tangkapan melewati sebuah ambang. Hujan daerah tangkapan adalah
  rata-rata penakarnya yang melapor. Ambangnya adalah hujan 1 jam, 3 jam, dan 24 jam, total badai, dan kurva
  intensitas-durasi I = a·D^−b terhadap intensitas rata-rata badai.

Sebuah badai berakhir setelah tiga jam dengan hujan kurang dari 0,5 mm per jam. Hujan anteseden adalah hujan tujuh hari
terakhir. Hujan anteseden efektif berkurang separuh setiap tiga hari. Sebuah pengakuan berlaku sampai statusnya berubah.
Penakar tanpa laporan selama 20 menit berstatus terlambat, dan setelah 60 menit berstatus berhenti. Detektor tanpa
pembacaan selama 20 menit berstatus luring.

Nilai bawaan untuk sungai baru adalah: 1 jam 20/40 mm, 3 jam 40/70 mm, 24 jam 80/120 mm, badai 60/100 mm, kurva a = 30
dan 45 dengan b = 0,6, dan deteksi aliran pada 800 count selama 120 s, dengan waspada pada 300.

## Deteksi

Setiap replika menjalankan deteksi setiap 30 s (`LAHAR_DETECT_EVERY`). Putaran deteksi berjalan di dalam transaksi tulis
di bawah advisory lock milik layanan, sehingga replika bergiliran dan tidak diperlukan Lease. Sebuah detektor membuka
peristiwa aliran ketika amplitudo per menitnya bertahan pada atau di atas ambang deteksi sungai itu selama durasi
minimum. Syaratnya, sungai itu tidak memiliki deteksi dalam satu jam sebelumnya. Selama peristiwa itu terbuka, detektor
lain di sungai yang melihat hal yang sama menambahkan pengamatannya. Pengamatan pertama dan terakhir menghasilkan
kecepatan muka aliran. Tanpa kecepatan terukur, waktu tiba mengasumsikan 5 m/s. Peristiwa yang ditolak tidak menerima
pengamatan baru, dan penolakannya mengakhiri alarm aliran.

## Peringatan

Kirim peringatan lahar membuka draf Broadcast yang sudah terisi dari templat, grup, dan wilayah sungai itu, dengan
tempat-tempat di bawahnya dan waktunya. Status aliran atau siaga menambahkan CAP dan meminta pengakuan. Aturan Broadcast
sendiri yang menyetujui dan mengirimnya. Aplikasi mencatat broadcast itu pada alarm
(`POST /v1/alarms/{river}/warnings`). Lahar yang dicatat dari deteksi itu menyimpan peringatan tersebut, sehingga
tenggang waktu peringatannya diketahui.

## Kawasan rawan bencana

Jika gunung api memiliki [peta kawasan rawan bencana](../architecture/settings.md#kawasan-rawan-bencana), halaman
ringkasan menggambarnya di bawah sungai-sungai dan menyebutkan kawasan setiap tempat, penakar, dan detektor. Peta hujan
dapat menampilkan garis batas kawasan; di sana garis ini awalnya mati agar warna hujan tetap mudah dibaca. Kawasan tidak
mengubah alarm apa pun.

## Pembacaan

Pembacaan datang melalui tiga cara:
- **Telemetri:** penakar atau detektor yang menyebutkan stasiun dan kanal disalin dari API data (`/v1/observations`)
  pada setiap putaran, sebagai `service:lahar`.
- **Dikirim:** sebuah layanan penulis mengirim pembacaan ke `POST /v1/readings` (izin `lahar.readings.write`, relasi
  `writer` pada platform, tidak dapat didelegasikan kepada orang).
- **Contoh:** khusus untuk demo, `LAHAR_SIMULATE=true` menulis contoh pembacaan setiap menit. Pengaturan ini ditolak di
  produksi.

## Siapa boleh melakukan apa

Izin berada pada platform (bagian `lahar.*` di `contracts/authz/permissions.yaml`):
- pembaca membaca semuanya;
- analis dan operator mengakui alarm dan mencatat lahar;
- analis meninjau deteksi;
- operator mencatat peringatan;
- peninjau mengubah sungai, tempat, penakar, detektor, ambang, dan pengaturan peringatan.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` membuat basis data, menerbitkan token layanan, menjalankan `lahar seed`
  (contoh sungai, penakar, detektor, deteksi, dan lahar untuk gunung api pertama di registri, hanya ditulis bila belum
  ada sungai), dan menjalankan layanan di :8116 dengan pembacaan simulasi. Musim dimulai pada bulan November
  (`LAHAR_SEASON_START_MONTH`).
- **Pengujian:** `go test ./internal/lahar/` berjalan pada penyimpanan di memori dengan aturan yang sama. Isi
  `TEST_POSTGRES_URL` untuk menjalankannya pada Postgres.
- **Ujung ke ujung:** `make e2e-lahar` berjalan terhadap demo dengan proses masuk yang sebenarnya. Pengujian ini
  mengirim pembacaan, menunggu deteksi, mengakui, mencatat peringatan Broadcast, meninjau dan mencatat sebuah lahar,
  lalu menghapus apa yang dibuatnya.
- **Di kluster:** `deploy/k8s/base/lahar`. Sebuah Job migrasi berjalan lebih dahulu, lalu dua replika berjalan dengan
  `LAHAR_MIGRATE=check`. Rahasianya adalah `lahar-database` dan `lahar-service-token`, yaitu token layanan IAM untuk
  `service:lahar` yang disimpan di OpenBao pada `platform/lahar-service-token`. Berikan kepadanya peran pembaca dan
  penulis pada platform.
