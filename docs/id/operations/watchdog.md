<!-- Translated from ../../operations/watchdog.md version 5e43579464e7 -->

# Watchdog di luar platform

Kaldera memantau stasiun, layanan, dan dirinya sendiri, lalu memanggil tim piket. Jika Kaldera berhenti seluruhnya,
panggilannya ikut berhenti: listrik padam di ruang server terlihat sama seperti malam yang tenang. Watchdog adalah
program kecil di mesin lain yang memeriksa dari sana apakah Kaldera masih bekerja, dan langsung memberi tahu orang jika
tidak. Tidak satu pun pesannya melewati Kaldera.

Watchdog tidak menggantikan [layanan kesehatan](monitoring.md) atau [alarm](../duty/alarms.md), yang mengetahui stasiun
atau layanan mana yang bermasalah. Watchdog menangani keadaan ketika keduanya sendiri sudah diam.

## Yang diketahuinya

Setiap 30 detik, watchdog bertanya kepada Kaldera melalui alamat konsol. Pesannya dalam bahasa Inggris:

| Pesan | Artinya | Periksa lebih dahulu |
|---|---|---|
| Kaldera cannot be reached | alamat konsol tidak menjawab | listrik, jaringan, kluster, sertifikat |
| Kaldera's health service does not answer properly, atau stopped checking | konsol menyala, tetapi tidak ada yang menilai apa pun di belakangnya | pod `health`, basis data |
| No new data from any station | data terbaru dari semua stasiun lebih tua dari 10 menit | gateway, tautannya, ingest |
| Kaldera stopped evaluating alarms | layanan alarm tidak membaca kesehatan platform selama 5 menit | pod `alarms` |
| Kaldera could not tell anyone about an alarm | sebuah alarm terbuka dan setiap panggilannya gagal, atau tidak ada yang bertugas | jadwal piket, kontak, kanal Broadcast |
| It refuses the watchdog's token | token kedaluwarsa, dicabut, atau kehilangan perannya | terbitkan token baru |

Sebuah masalah harus bertahan tiga putaran sebelum diberitahukan, sehingga gangguan singkat atau layanan yang dimulai
ulang tidak mengirim apa pun. Selama masalah berlangsung, pesan datang lagi setiap jam, dan sekali lagi ketika sudah
selesai.

Satu stasiun yang diam tidak mengirim apa pun di sini: itu adalah alarm di Kaldera.

## Tempat memasangnya

Pasang di mesin yang tidak ikut gagal bersama Kaldera: bukan di dalam kluster, bukan pada catu daya yang sama, dan
sebaiknya dengan sambungan internet sendiri (modem seluler sudah cukup). Komputer papan tunggal yang kecil sudah memadai.

Jika watchdog rusak, atau seluruh lokasi kehilangan listrik, watchdog juga tidak dapat memberi tahu siapa pun. Dua hal
menangani keadaan itu:

- **Ping ke luar.** Setelah setiap putaran, watchdog membuka alamat di `ping`. Layanan di tempat lain yang menunggunya
  membunyikan alarm ketika ping berhenti. Layanan itu dapat berupa layanan "dead man's switch" yang disewa, atau watchdog
  kedua di lokasi lain ([di bawah](#dua-watchdog)). Sambungannya mengarah ke luar, sehingga tidak ada port yang perlu
  dibuka. Ping juga berhenti selama tidak satu pun pesan watchdog diterima.
- **Pesan setiap hari** pada `daily_at`, yang menyatakan bahwa watchdog berjalan. Jika pesan itu tidak datang, periksa
  watchdog.

Gunakan sedikitnya dua cara untuk menghubungi orang. Jika salah satunya berhenti menerima pesan, yang lain
memberitahukannya.

## Memasangnya

1. Terbitkan token layanan di aplikasi Akses pada konsol (Token layanan, jenis layanan, subjek `watchdog`), dan berikan
   peran viewer pada platform kepada `service:watchdog`. Watchdog tidak memerlukan lebih dari itu; watchdog hanya membaca.
2. Bangun programnya dan salin ke mesin tersebut. Programnya satu berkas dan tidak memerlukan yang lain:

   ```sh
   cd platform
   CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -o kaldera-watchdog ./cmd/watchdog
   ```

   Gunakan `GOARCH=amd64` untuk PC biasa. Letakkan di `/usr/local/bin/kaldera-watchdog`.
3. Salin `deploy/systemd/watchdog.example.json` ke `/etc/kaldera/watchdog.json`, `watchdog.env.example` ke
   `/etc/kaldera/watchdog.env` (pemilik root, mode 0600), dan `kaldera-watchdog.service` ke `/etc/systemd/system/`. Isi
   dua berkas pertama.
4. Coba sebelum dijalankan seterusnya:

   ```sh
   set -a; . /etc/kaldera/watchdog.env; set +a
   kaldera-watchdog check   # memeriksa sekali dan mencetak temuannya; tidak mengirim apa pun
   kaldera-watchdog test    # mengirim pesan uji kepada semua orang
   ```

5. `systemctl enable --now kaldera-watchdog`. Sebuah pesan menyatakan bahwa watchdog sudah mulai.
6. Buktikan: putuskan watchdog dari Kaldera selama dua menit, misalnya dengan mencabut jaringan kantor sementara sambungan
   internetnya sendiri tetap menyala, lalu tunggu pesannya. Ulangi setiap kali Anda berlatih menghadapi alarm.

## Konfigurasi

`${NAME}` di dalam URL, token, atau kata sandi diganti dengan variabel lingkungan bernama itu, sehingga berkas JSON tidak
memuat rahasia.

| Kunci | Bawaan | Arti |
|---|---|---|
| `name` | wajib | apa yang dipantau; setiap pesan diawali dengannya |
| `every` | `30s` | jarak antarputaran |
| `fail_after` | `3` | jumlah putaran berturut-turut sebelum masalah diberitahukan |
| `repeat_every` | `1h` | seberapa sering masalah yang berlanjut diberitahukan lagi |
| `daily_at`, `timezone` | `08:00`, `UTC` | pesan harian, atau `off`; waktu di dalam pesan memakai zona waktu ini, misalnya `Asia/Tokyo` |
| `ca_file` | | sertifikat tambahan yang dipercaya, untuk lokasi dengan otoritas sertifikat sendiri |
| `listen` | | alamat untuk menerima beat, misalnya `:8097` |

`checks`, masing-masing dengan `id` dan `kind`:

| Jenis | Pengaturan |
|---|---|
| `kaldera` | `url` (alamat konsol), `token`, dan batas usia: `data_within` (`10m`), `health_within` (`2m`), `alarms_within` (`5m`). `0s` mematikan salah satunya |
| `http` | `url` harus menjawab tanpa kesalahan; dengan `contains`, jawabannya harus memuat teks itu |
| `beat` | sesuatu yang lain harus melapor: `token`, `within` (`5m`) |

`notify`, masing-masing dengan `id` dan `kind`:

| Jenis | Pengaturan |
|---|---|
| `telegram` | `token` (milik bot), `chat_id` |
| `email` | `host`, `port` (`587` dengan STARTTLS, atau `465`), `username`, `password`, `from`, `to`. `plain: true` mengizinkan relay tanpa TLS, dan berarti tanpa kata sandi |
| `webhook` | `url`, `token` (opsional, dikirim sebagai bearer token). Penerimanya mendapat JSON berisi `kind`, `site`, `title`, `text`, dan `at`, untuk gateway SMS atau obrolan tim yang membaca `text` |

Jangan mengirim email melalui server email yang berjalan di mesin atau catu daya yang sama dengan Kaldera.

## Dua watchdog

Watchdog kedua di lokasi lain dapat menunggu laporan dari yang pertama. Di watchdog kedua, isi `listen` dan tambahkan
sebuah pemeriksaan:

```json
{ "id": "office-watchdog", "kind": "beat", "within": "5m", "token": "${OFFICE_BEAT_TOKEN}" }
```

Di watchdog pertama, arahkan `ping` ke sana:

```json
"ping": { "url": "https://watchdog.other-site.example.org/beat/office-watchdog", "token": "${OFFICE_BEAT_TOKEN}" }
```

Penerimanya memakai HTTP biasa, jadi tempatkan proxy HTTPS di depannya. Penerima itu juga menjawab `/healthz` selama
putarannya terus selesai.

## Yang tidak dapat dilihatnya

- Pesan yang diterima tetapi tidak pernah dibaca. Panggilan Kaldera dianggap terkirim begitu kanalnya menerima.
- Apakah datanya benar. Watchdog hanya melihat bahwa ada data yang tiba.
- Pekerjaan terencana. Selama pemutakhiran yang mematikan Kaldera, watchdog tetap mengirim pesannya seperti biasa.
