<!-- Translated from ../../edge/station-access.md version 1b12f57bcccf -->

# Akses jarak jauh ke stasiun

Administrator dapat meminta, dari halaman stasiun di konsol, sebuah shell di stasiun itu selama 5 menit hingga 2 jam.
Layanan akses menandatangani sertifikat SSH berumur pendek untuk teknisi dan menaruh sesinya (ID dan waktu berakhirnya,
tanpa rahasia) dalam keadaan yang diinginkan milik stasiun. Dalam satu selang heartbeat, agen:
1. mengambil kunci bergabung sekali pakai untuk sesi itu dari layanan akses, dengan token perangkatnya sendiri;
2. bergabung ke jaringan privat sebagai node sementara (`station-<id>`), dengan pustaka Tailscale yang tertanam di agen:
   tanpa klien terpisah, tanpa root, tanpa port terbuka di stasiun;
3. meneruskan port TCP 22 di alamat privatnya ke sshd milik stasiun itu sendiri (`AGENT_REMOTE_SSH_ADDR`). Tidak ada hal
   lain di stasiun yang dapat dijangkau melaluinya.

Sesi berakhir pada waktu berakhirnya menurut jam stasiun sendiri, bahkan jika platform tidak dapat dijangkau saat itu;
sesi juga berakhir ketika keadaan yang diinginkan tidak lagi memuatnya ("Akhiri sekarang") atau agen berhenti. Agen
kemudian keluar dari jaringan dan menghapus keadaannya (`<DATA_DIR>/remote-access`). Paling banyak ada satu sesi pada
satu waktu. Upaya bergabung yang gagal dicoba ulang dengan jeda yang makin panjang sampai waktu berakhir.

Heartbeat melaporkannya (`remote_access`: mati, sedang bergabung, terhubung sampai waktu tertentu, gagal beserta
alasannya, atau ditolak), begitu juga komponen kesehatan `remote-access`, yang berstatus gagal hanya selama upaya
bergabung gagal. Selama akses jarak jauh menyala, heartbeat juga membawa kunci publik host SSH milik stasiun
(`AGENT_REMOTE_HOST_KEY`). Kunci itu dikirim dengan kredensial perangkat milik stasiun sendiri, dan layanan akses
memberikannya kepada teknisi sebagai baris `known_hosts`, sehingga ssh memeriksa identitas stasiun tanpa CA host di
stasiun.

**Di konsol.** Di halaman stasiun, tab Akses jarak jauh (administrator) meminta alasan, durasi, dan kunci publik
teknisi, lalu menampilkan sertifikat (salin atau unduh), baris `known_hosts`, dan perintah `ssh`. Setelah itu tab
tersebut mengikuti keadaan stasiun: menunggu heartbeat-nya, sedang bergabung, terhubung sampai waktu tertentu, gagal,
atau ditolak (akses jarak jauh mati di stasiun), dengan hitung mundur dan "Akhiri sekarang". Teknisi lebih dahulu
bergabung ke jaringan privat (klien Tailscale, seperti untuk server) lalu terhubung dengan
`ssh kalstation@station-<id>`. Sesi juga ada di halaman Akses jarak jauh pada aplikasi Identitas & akses, sebagai
pemberian akses untuk `station:<id>`; mencabutnya di sana mengakhiri sesi itu.

**Menyiapkan stasiun.** Jalankan `deploy/station/prepare-station.sh` sebagai root, dengan `SSH_USER_CA_FILE` diisi kunci
publik CA klien. Skrip ini aman dijalankan ulang. Skrip membuat akun `kalstation` (tanpa kata sandi; sudo tanpa kata
sandi hanya dengan `STATION_SUDO=1`) dan mengatur sshd seperti di server platform:
- hanya sertifikat yang ditandatangani CA klien, untuk principal `kalstation`;
- tanpa kata sandi, tanpa login keyboard-interactive, tanpa login root, tanpa berkas authorized keys;
- daftar pencabutan `/etc/ssh/revoked_keys` (dijaga tetap mutakhir dengan `ACCESS_URL`, seperti di server);
- `LogLevel VERBOSE`, sehingga log stasiun sendiri memuat ID kunci setiap sertifikat (teknisi dan pemberian aksesnya);
- hanya mendengarkan di `127.0.0.1`: sshd kemudian dapat dijangkau melalui agen selama sebuah sesi, atau dari konsol
  lokal, dan tidak lagi dari jaringan stasiun. Gunakan konsol lokal untuk akses darurat (break-glass).

Tanpa berkas CA, skrip tidak mengubah pengaturan sshd, sehingga akses ke stasiun tidak dapat terkunci.

**Log.** Agen mencatat log pada tingkat warn, sehingga baris-baris ini selalu ada di antara log stasiun jika
`AGENT_LOGS_URL` diisi: bergabung dan keluar (sesi, hostname, waktu berakhir, mengapa berakhir), setiap koneksi yang
diteruskan ketika dibuka dan ketika ditutup (alamat jaringan privat teknisi, jumlah byte tiap arah, durasi), dan upaya
bergabung yang gagal. Pesan dari pustaka itu sendiri dicatat pada tingkat debug dan tidak pernah dikirim ke Tailscale.
sshd melihat setiap sesi seolah-olah datang dari 127.0.0.1; baris log agen memberikan sumber yang sebenarnya.

| Variabel | Bawaan | |
| --- | --- | --- |
| `AGENT_REMOTE_ACCESS` | off | `on` mengizinkan keadaan yang diinginkan membuka sesi. Selama off, agen mengabaikan permintaan dan melaporkan `refused`. |
| `AGENT_ACCESS_URL` | kosong | Layanan akses tempat agen mengambil kunci bergabung. Tanpa nilai ini akses jarak jauh tetap mati. |
| `AGENT_REMOTE_SSH_ADDR` | 127.0.0.1:22 | sshd milik stasiun. |
| `AGENT_REMOTE_HOST_KEY` | /etc/ssh/ssh_host_ed25519_key.pub | Kunci publik host-nya, dilaporkan agar teknisi dapat menetapkannya (pin). Jika tidak dapat dibaca: tidak dilaporkan, dan teknisi memeriksa sidik jarinya secara manual. |

Untuk menyalakannya, setelah menyiapkan stasiun: di `/etc/kaldera/agent.env`, atur `AGENT_REMOTE_ACCESS=on` dan
`AGENT_ACCESS_URL` ke layanan akses sebagaimana dijangkau dari stasiun (host konsol dan `/api/access`, misalnya
`https://platform.example/api/access`), lalu mulai ulang agen. Agen mengautentikasi diri dengan `DEVICE_TOKEN` miliknya;
stasiun yang hanya memakai sertifikat perangkat belum dapat bergabung.

Koneksi yang diteruskan ditutup jika tidak ada lalu lintas ke arah mana pun selama 30 menit. Sesi melalui tautan radio
mungkin direlai melalui kantor pusat: cukup baik untuk shell, lambat untuk menyalin berkas besar.
