<!-- Translated from ../../edge/fleet.md version 93c306892329 -->

# Pembaruan fleet: agen dan program

## Memperbarui agen

Stasiun memperbarui agennya dari platform. Build ditandatangani secara luring, dan setiap stasiun memeriksa tanda
tangannya dengan kunci tepercaya miliknya sendiri sebelum menjalankan apa pun.

1. Sekali saja, buat kunci rilis dan simpan secara luring: `fleet release keygen -out release.key` mencetak kunci
   publiknya. Pasang kunci publik itu di setiap stasiun (`/etc/kaldera/release-keys`) dan berikan kepada layanan fleet
   (`FLEET_RELEASE_KEYS`). Dua kunci dapat dipercaya sekaligus, sehingga sebuah kunci dapat diganti tanpa jeda.
2. Beri tag rilis agen `edge-v0.2.0` dan bangun: `make edge-dist` mengambil versi dari tag `edge-v*` terbaru
   (`EDGE_VERSION=0.2.0` mengaturnya secara manual). Tag platform `vX.Y.Z` tidak pernah mengubahnya; build tanpa tag
   adalah `0.0.0-dev.<sha>`.
3. Tanda tangani dan unggah build setiap platform:

   ```sh
   SIG=$(fleet release sign -key release.key -version 0.2.0 -platform linux-arm64 -in dist/edge/linux-arm64/agent)
   fleet release upload -url https://platform.example/api/fleet -token $ADMIN_TOKEN \
     -version 0.2.0 -platform linux-arm64 -sig "$SIG" -in dist/edge/linux-arm64/agent
   ```

   Build agen kustom menambahkan `-flavor <its flavor>` pada kedua perintah. Tanda tangan mencakup flavor, sehingga
   sebuah build tidak dapat diberi label ulang sebagai build flavor lain.

4. Mulai peluncuran di aplikasi Pembaruan agen di konsol: stasiun kanari lebih dahulu, lalu gelombang-gelombang
   berikutnya. Sebuah cincin (tahap) baru berlanjut ketika stasiun-stasiunnya menjalankan build itu, telah
   mengonfirmasinya, dan tetap sehat selama waktu pengamatan; pengembalian ke versi sebelumnya di stasiun mana pun
   menghentikan peluncuran. Sebuah peluncuran berlaku untuk satu flavor (agen standar, atau agen kustom yang dipilih
   sebagai subjeknya), dan hanya stasiun yang menjalankan flavor itu yang ikut serta.

   Administrator dapat menjeda, melanjutkan, atau membatalkan peluncuran. Pembatalan mengembalikan stasiun yang sudah
   diberi build itu ke versi yang dijalankannya sebelumnya.

Di stasiun, agen mengunduh build, memeriksa hash dan tanda tangannya, menyimpannya di samping build yang sedang dipakai,
beralih, lalu memulai ulang ke build itu. Build baru mengonfirmasi dirinya setelah berjalan sehat selama beberapa waktu;
build yang terus gagal mulai dikembalikan ke versi sebelumnya, oleh agen atau, jika sama sekali tidak dapat mulai, oleh
skrip penjaga systemd (`deploy/systemd/kaldera-agent-guard.sh`).

Tanda tangan mencakup versi, platform, dan SHA-256 dari byte-nya (`shared/release`), sehingga tidak dapat dipindahkan ke
byte lain, versi lain, atau platform lain. Layanan fleet memeriksanya saat unggah untuk menemukan kesalahan lebih awal;
stasiun memeriksanya lagi dan tidak menjalankan yang lain, sehingga platform yang disusupi tidak dapat membuat stasiun
menjalankan kode tanpa tanda tangan. Versi yang pernah dikembalikan atau ditolak tidak dicoba lagi sampai rilis lain
ditetapkan. Hanya agen yang diperbarui dengan cara ini: sistem operasi dan firmware tidak.

`make e2e-update` menjalankan hal-hal ini di komputer ini dengan layanan yang sebenarnya: pembaruan bertanda tangan yang
terpasang dan terkonfirmasi, pembaruan rusak yang dikembalikan dan menghentikan peluncurannya, serta build flavor kustom
yang tidak pernah diambil oleh stasiun standar.

## Memasang program

Agen menjalankan program yang ditetapkan untuk sebuah stasiun, dari bundel bertanda tangan, dan memperbaruinya dengan
cara yang sama seperti memperbarui dirinya sendiri. Kunci rilisnya sama dengan kunci untuk build agen.

1. Kemas direktori program beserta perintah yang memulainya. Perintah itu ada di dalam bundel bertanda tangan, sehingga
   platform dapat memilih rilis mana yang dijalankan stasiun, tetapi tidak pernah dapat memilih apa yang dieksekusinya.

   ```sh
   fleet program pack -name so2-sensor -version 1.0.0 -dir ./so2-sensor -cmd "python3 -I main.py" -out so2-sensor-1.0.0.tar.gz
   SIG=$(fleet program sign -key release.key -name so2-sensor -version 1.0.0 -platform any -in so2-sensor-1.0.0.tar.gz)
   fleet program upload -url https://platform.example/api/fleet -token $ADMIN_TOKEN \
     -name so2-sensor -version 1.0.0 -platform any -sig "$SIG" -in so2-sensor-1.0.0.tar.gz
   ```

   Program yang diinterpretasi memakai platform `any`; program yang dikompilasi memiliki satu bundel per platform
   (`linux-arm64`, ...). Interpreter tidak ada di dalam bundel: interpreter harus sudah terpasang di stasiun.
2. Tetapkan program itu ke sebuah stasiun di aplikasi Pembaruan agen di konsol, pada bagian Program, dengan versi dan
   konfigurasi. Setiap kunci konfigurasi sampai ke program sebagai `KALDERA_CONFIG_<KEY>`.
3. Versi berikutnya disebarkan sebagai peluncuran program itu, cincin demi cincin, seperti pada agen.

Program berjalan dari direktori data agen, sebagai pengguna milik agen, dengan:
- `KALDERA_AGENT_SOCKET`, yang dibaca oleh SDK;
- `KALDERA_PROGRAM`, `KALDERA_PROGRAM_VERSION`, dan `KALDERA_STATION`;
- konfigurasinya.

Tanda tangan program memiliki prefiksnya sendiri (`release.ProgramMessage`), sehingga tanda tangan agen tidak pernah
diterima sebagai tanda tangan program, dan sebaliknya. Program berjalan sebagai pengguna milik agen di dalam
sandbox-nya, dengan akses yang sama ke port serial dan jaringan. Agen menghentikan program yang tidak lagi ditetapkan.
Versi, keadaan berjalan, keadaan pembaruan, dan jumlah mulai ulang setiap program ada di setiap heartbeat, dan di sana
program tampil sebagai komponen kesehatan. Program masih dapat berjalan dari unit systemd-nya sendiri
(`deploy/systemd/kaldera-program@.service`), tetapi dalam hal itu agen tidak mengawasi maupun memperbaruinya.

Program tidak diberi token stasiun. Agen memulainya ulang dengan jeda yang makin panjang ketika program itu keluar, dan
menyimpan keluarannya di `programs/<name>/log`. Versi baru berjalan dalam masa percobaan. Versi yang terus-menerus
keluar dikembalikan ke versi sebelumnya dan tidak dicoba lagi.

`make e2e-programs` menjalankannya di komputer ini dengan layanan yang sebenarnya:
- program bertanda tangan terpasang dan berjalan dengan konfigurasinya;
- versi baru terkonfirmasi;
- versi yang rusak dikembalikan dan menghentikan peluncurannya;
- bundel yang diubah setelah ditandatangani ditolak.

## Di kluster

Layanan fleet menyimpan build agen yang bertanda tangan di penyimpanan objek (bucket `kaldera-releases`) dan
meluncurkannya melalui layanan device. Stasiun mengunduh build dari host device, yang meneruskan `/v1/releases/` ke
layanan fleet. Hanya kunci publik rilis yang masuk ke kluster (`fleet-release-keys`); kunci privatnya tetap luring pada
orang-orang yang membuat rilis. Setiap stasiun memerlukan kunci publik yang sama di `/etc/kaldera/release-keys` dan
skrip penjaga di `/usr/local/lib/kaldera/agent-guard.sh` (`deploy/systemd`).
