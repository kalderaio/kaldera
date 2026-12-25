<!-- Translated from ../../operations/server-access.md version 239cd1fad4a5 -->

# Akses jarak jauh ke server

Teknisi menjangkau server melalui jaringan privat (Headscale dan klien Tailscale) dan masuk dengan sertifikat SSH yang
ditandatangani OpenBao untuk paling lama 8 jam. Tidak ada jalan masuk lain melalui SSH, dan konsol tidak pernah
membuka shell: konsol tidak pernah melihat kunci privat.

Seseorang yang memiliki `remote_access_requester` pada server tujuan meminta akses di halaman Akses jarak jauh pada
aplikasi Identitas & akses dengan menyertakan kunci publiknya, alasan, dan durasi. Layanan `access` menandatangani sertifikat
melalui OpenBao dengan AppRole miliknya sendiri serta menetapkan principal dan ID kunci (email teknisi dan ID
pemberian akses); peminta tidak menentukan keduanya. Layanan itu mengembalikan sertifikat, baris `@cert-authority`
untuk CA host, dan perintah `ssh`, lalu mencatat pemberian akses tersebut (siapa, tujuan, alasan, sidik jari kunci,
waktu terbit, waktu kedaluwarsa). Halaman itu menampilkan pemberian akses yang aktif beserta sisa waktunya dan
pemberian akses yang sudah lewat. Mencabut pemberian akses memasukkan ID kuncinya ke daftar pencabutan yang diambil
server setiap menit. `kaladmin` adalah satu akun bersama; orangnya dikenali dari ID kunci pada sertifikat.

**Headscale** berjalan di `kaldera-remote-access` pada sebuah alamat LoadBalancer (HTTPS 443 dan STUN 3478/UDP, dengan
relay bawaan). Sebelum sinkronisasi pertama, isi di `deploy/remote-access/headscale`: `server_url`, `derp.server.ipv4`
(alamat yang dijangkau lokasi lain, diteruskan oleh router ke alamat LoadBalancer di `workload.yaml`),
`dns.base_domain`, dan nama pada sertifikat. Klien memeriksa sertifikat TLS terhadap penyimpanan sertifikat sistemnya,
jadi pasang CA internal di server dan komputer teknisi, atau terbitkan sertifikat itu dari CA yang mereka percayai.
Siapa yang dapat menjangkau apa diatur di `acl.hujson`: `group:platform-admins` menjangkau `tag:server` dan
`tag:station` hanya pada port 22; server dan stasiun tidak dapat menjangkau siapa pun. Perintah admin dijalankan di
dalam pod:

```sh
kubectl -n kaldera-remote-access exec deploy/headscale -- headscale users create alice
kubectl -n kaldera-remote-access exec deploy/headscale -- headscale preauthkeys create --tags tag:server --expiration 1h
```

Tambahkan setiap administrator ke `group:platform-admins` sebagai `alice@`. Teknisi memasang klien Tailscale dan
menjalankan `tailscale up --login-server https://<server_url host>`; seorang admin menyetujui node itu dengan perintah
`headscale auth register` yang ditampilkan klien.

**OpenBao** (sekali, setelah di-unseal; jalankan lagi setelah setiap perubahan, skrip ini tidak pernah mengganti kunci
CA):

```sh
kubectl -n openbao exec -i openbao-0 -- env BAO_TOKEN=<admin token> SSH_HOST_DOMAINS=office.example.lan,ts.example.lan \
  sh -s < deploy/openbao/ssh-setup.sh
kubectl -n openbao exec -i openbao-0 -- env BAO_TOKEN=<admin token> sh -s print-approle < deploy/openbao/ssh-setup.sh
kubectl -n openbao exec -i openbao-0 -- env BAO_TOKEN=<admin token> SSH_HOST_DOMAINS=... sh -s public-keys < deploy/openbao/ssh-setup.sh
```

Skrip ini membuat mount `ssh-client-signer` (peran `platform-admin`: principal `kaladmin`, kunci Ed25519, 1 jam secara
bawaan, paling lama 8 jam, `permit-pty` dan `permit-port-forwarding`; peran `station-admin`: CA dan aturan yang sama
untuk principal `kalstation`, 30 menit secara bawaan, paling lama 2 jam) dan `ssh-host-signer` (peran `platform-host`, nama host di bawah
`SSH_HOST_DOMAINS`, 30 hari), policy `access-service` (menandatangani sebagai `platform-admin` dan `station-admin`,
membaca kunci publik kedua CA), serta AppRole `access-service`. `print-approle` menampilkan role ID dan secret ID
baru: simpan keduanya di KV OpenBao pada `platform/access-approle` (`role-id`, `secret-id`), jangan pernah di berkas
dalam git. Secret ID berlaku 30 hari (`APPROLE_SECRET_ID_TTL`); buat yang baru sebelum masa itu habis.

**Setiap server** (`deploy/cluster/prepare-node.sh`, jalankan lagi setelah OpenBao, layanan akses, dan Headscale
aktif):

```sh
SSH_USER_CA_FILE=trusted-user-ca.pub SSH_HOST_CERT_FILE=ssh_host_ed25519_key-cert.pub \
ACCESS_URL=https://access.office.example.lan HEADSCALE_URL=https://headscale.office.example.lan \
TAILSCALE_AUTHKEY_FILE=/root/authkey deploy/cluster/prepare-node.sh
```

- CA klien berasal dari berkas itu, atau dari `BAO_ADDR` (`/v1/ssh-client-signer/public_key`) jika server dapat
  menjangkau OpenBao. Selama CA itu belum terpasang, pengaturan sshd tidak diubah.
- Sertifikat host: tandatangani `/etc/ssh/ssh_host_ed25519_key.pub` dengan `ssh-setup.sh sign-host <file> <names>`
  lalu bawa hasilnya, atau berikan `BAO_ADDR` dan `BAO_TOKEN` (token berumur pendek dengan policy `ssh-host-sign`).
  Sertifikat berlaku 30 hari. Untuk pembaruannya, beri server itu AppRole sendiri:
  `ssh-setup.sh enrol-host <id> <names>` membuat peran yang hanya dapat menandatangani nama-nama tersebut (sehingga
  server yang dibobol tidak dapat menyamar sebagai server lain) dan menampilkan kredensialnya; berikan berkasnya
  sebagai `SSH_HOST_APPROLE_FILE` bersama `BAO_ADDR` (`SSH_HOST_ID` bawaannya `hostname -s`). Timer
  `kaldera-host-cert` memeriksa setiap hari dan memperbarui sertifikat jika sisa masa berlakunya kurang dari 10 hari.
  Tanpa AppRole itu, jalankan lagi skripnya sebelum sertifikat kedaluwarsa.
- sshd (`/etc/ssh/sshd_config.d/kaldera.conf`): hanya pengguna `kaladmin`, hanya sertifikat, tanpa kata sandi, tanpa
  root, `LogLevel VERBOSE` (ID kunci sertifikat, yaitu email teknisi dan pemberian aksesnya, tercatat di log setiap
  kali masuk).
- Daftar pencabutan (`/etc/ssh/revoked_keys`) diambil setiap menit dari `ACCESS_URL/v1/access/revoked-keys` (timer
  `kaldera-revoked-keys`), dengan `If-None-Match` berisi ETag terakhir; jika pengambilan gagal, daftar sebelumnya
  tetap dipakai.
- `tailscale` dipasang dari mirror paket dan bergabung sebagai `tag:server`. Berkas kunci pra-autentikasi dihapus
  setelah dipakai; jangan pernah memasukkannya ke commit.

**Stasiun** ([akses jarak jauh ke stasiun](../edge/station-access.md)). Administrator membuka sesi ke satu stasiun dari
halaman stasiun itu di konsol; agen stasiun bergabung ke jaringan privat hanya selama jangka waktu tersebut dan
meneruskan port 22 ke sshd milik stasiun itu sendiri. Di KV OpenBao, layanan akses memerlukan
`platform/access-headscale` (`api-key`) dan `platform/access-device-token` (`token`, token layanan IAM dengan `admin`,
untuk desired state di layanan perangkat); External Secrets menempatkan keduanya bersama CA internal di Secret
`access-stations`:

```sh
kubectl -n kaldera-remote-access exec deploy/headscale -- headscale apikeys create --expiration 90d
```

Segera simpan kunci yang ditampilkan di OpenBao dan jangan di tempat lain; buat yang baru sebelum kunci itu
kedaluwarsa (`headscale apikeys expire` untuk yang lama). Layanan akses menjangkau API Headscale di dalam kluster
(`https://headscale.kaldera-remote-access.svc`, salah satu nama pada sertifikat Headscale) dan memberi stasiun
`ACCESS_HEADSCALE_LOGIN_SERVER` (`server_url`) sebagai tempat bergabung; isi variabel itu dan
`ACCESS_HEADSCALE_BASE_DOMAIN` (`dns.base_domain`) di workload akses untuk lokasi tersebut. Jalankan lagi
`ssh-setup.sh` untuk peran `station-admin`.

Kunci yang dibuat layanan ini hanya sekali pakai, untuk node sementara (ephemeral) dengan tag `tag:station`, dan
kedaluwarsa saat sesi berakhir; kunci itu tidak dimiliki pengguna mana pun. Ketika sesi berakhir (dengan Akhiri
sekarang, pencabutan pemberian aksesnya, atau tibanya waktu akhir), layanan mengosongkan desired state stasiun,
menghapus node stasiun dari Headscale, dan, jika sesi diakhiri lebih awal, mencabut sertifikatnya. Penyisiran setiap
10 detik menangani sesi yang habis waktunya dan mencoba ulang pembersihan yang gagal.

**Setiap stasiun:** jalankan `deploy/station/prepare-station.sh` dengan CA klien, lalu aktifkan akses jarak jauh di
pengaturan agen (lihat panduan stasiun, Akses jarak jauh). sshd stasiun tidak memerlukan sertifikat host: agen
melaporkan kunci host-nya, dan teknisi menerimanya sebagai baris `known_hosts`.

**Akses darurat (break-glass).** Jika Headscale, OpenBao, atau layanan akses tidak berfungsi, masuklah di konsol lokal
atau konsol out-of-band server dengan akun administrator lokal instalasi itu (kata sandinya disimpan secara luring,
bukan di OpenBao); pengaturan sshd tidak berlaku di sana, dan `AllowUsers` membuat akun itu tidak dapat masuk melalui
SSH. Jika hanya layanan akses yang tidak berfungsi, admin OpenBao dapat menandatangani sertifikat secara langsung:
`bao write -field=signed_key ssh-client-signer/sign/platform-admin public_key=@id_ed25519.pub key_id="<email> break-glass <reason>"`.
