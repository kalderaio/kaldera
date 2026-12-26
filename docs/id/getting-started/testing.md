<!-- Translated from ../../getting-started/testing.md version 3dca9d4b702e -->

# Memeriksa perubahan

Pengujian unit, pemeriksaan statis, dan rangkaian pengujian ujung ke ujung.

```sh
make check         # membangun, vet, dan menguji setiap modul Go; memvalidasi overlay Kubernetes
make build         # membangun setiap modul Go
make test          # pengujian unit
make vet           # pemeriksaan statis
make python-check  # layanan dan SDK Python
make vulnerability-scan  # celah keamanan yang diketahui pada pustaka yang dipakai (perlu Docker dan internet)
cd console && npx tsc -b && npx vitest run   # konsol
```

Di GitHub, `.github/workflows/ci.yml` menjalankan semua ini untuk setiap pull request dan setiap push ke `main`, disertai
pemindaian rahasia (`.gitleaks.toml` mendaftar positif palsu yang sudah diketahui). Wajibkan job `CI ok` dalam aturan
perlindungan branch. Pengujian integrasi basis data dan pengujian ujung ke ujung di bawah ini hanya dijalankan secara
manual; jalankan sebelum merilis.

`.github/workflows/vulnerabilities.yml` mencocokkan pustaka dengan daftar publik celah keamanan yang sudah diketahui
setiap hari, dan setiap kali sebuah dependensi berubah: Go dengan `govulncheck`, yang hanya melaporkan celah yang dapat
dijangkau kode kita, sedangkan konsol dan Python dengan `osv-scanner`. Pemindaian ini bukan bagian dari `CI ok`, sehingga
celah yang diumumkan hari ini tidak menahan pekerjaan lain; GitHub mengirim email bila pemindaian harian gagal. Untuk
memperbaiki temuan, naikkan versi pustakanya. Bila belum ada perbaikan, atau celahnya tidak dapat dijangkau di sini,
tambahkan ke `osv-scanner.toml` beserta alasan dan tanggal untuk memeriksanya kembali. Pemindaian mencakup pustaka,
bukan sistem operasi di dalam image.

Pengujian ujung ke ujung, masing-masing dengan stack yang baru:

```sh
make e2e           # kebenaran telemetri: gangguan, kill -9, crash di antara unggahan dan konfirmasi (sekitar 2 menit)
make e2e-waveform  # Scream! ke arsip ke ObsPy: gateway, latihan kegagalan, FDSN, RSAM (sekitar 4 menit)
make loadtest      # 50 stasiun pada 10 Hz selama 60 detik
make iam-smoke     # identitas: masuk, perubahan khusus admin, akses stasiun, audit
make e2e-update    # pembaruan agen stasiun: pembaruan bertanda tangan terpasang dan terkonfirmasi, yang rusak dikembalikan
make e2e-programs  # program yang dijalankan agen: pasang, perbarui, kembalikan yang rusak, tolak bundel yang diubah
make e2e-access    # akses jarak jauh: sertifikat SSH OpenBao terhadap sshd yang mirip sebuah node (sekitar 40 detik)
make e2e-station-access  # akses jarak jauh ke stasiun melalui agen dan Headscale (sekitar 2 menit)
```

`make e2e-access` hanya menjalankan kontainer `openbao` (mode dev, di memori) dan `sshd` (profil Compose `access`), lalu
menghentikannya di akhir. Pengujian ini menyiapkan OpenBao dengan `deploy/openbao/ssh-setup.sh`, menandatangani sertifikat
dengan cara yang sama seperti layanan akses (melalui AppRole-nya), dan memeriksa apa yang diterima dan ditolak sshd: tanpa
sertifikat, principal lain, kedaluwarsa, dicabut (KRL diambil seperti yang dilakukan sebuah node), CA lain, dan sertifikat
host melalui `@cert-authority`. Setelah itu layanan akses dibangun dan dijalankan terhadap OpenBao dan sshd yang sama
(memberi akses, masuk, mencabut, node mengambil daftar dari layanan), dan sertifikat host diperbarui dengan AppRole milik
server itu sendiri. Pengujian ini juga menjalankan `headscale configtest` pada konfigurasi Headscale. Untuk mengembangkan
layanan akses dengan OpenBao ini: `docker compose -f deploy/local/docker-compose.yml --profile access up -d openbao`, lalu
jalankan skrip penyiapan di dalam kontainer (`BAO_ADDR=http://127.0.0.1:8200`, token `kal-dev-root`, `SSH_HOST_DOMAINS`
diisi); OpenBao ada di `localhost:18200`, sshd di `localhost:2222`.

`make e2e-station-access` memakai komponen yang sebenarnya: Headscale 0.29 (HTTP biasa pada `127.0.0.1:18080`, relay
bawaan, `acl.hujson` dari repositori ditambah admin untuk pengujian), OpenBao yang disiapkan oleh `ssh-setup.sh`, sshd
stasiun yang dibangun dari `deploy/station` (pada `127.0.0.1:2223`), dan klien Tailscale seorang teknisi di dalam kontainer
yang berbagi jaringan dengan Headscale. Layanan perangkat, layanan akses, dan agen (dibangun dengan tag rilis) berjalan
di host dengan penyimpanan berkas di direktori sementara. Urutan pengujiannya:

- meminta sesi melalui API akses dan menunggu agen bergabung (sekitar 10 detik);
- masuk sebagai `kalstation` melalui node teknisi dengan sertifikat yang diterbitkan dan kunci host yang sudah ditetapkan,
  lalu memeriksa bahwa sshd mencatat ID kuncinya;
- mengakhiri sesi (node hilang dari Headscale, ssh gagal, sertifikat masuk daftar pencabutan stasiun);
- membiarkan sesi kedua habis waktunya dengan `ACCESS_DEV_MAX_STATION_SESSION=30s` (batas yang hanya untuk pengembangan).

Pengujian ini hanya menjalankan kontainer `openbao`, `headscale`, `station-sshd`, dan `engineer` (profil Compose
`station-access`), lalu menghapusnya di akhir.

Untuk `make e2e-waveform`, `ARCHIVE_BACKEND=s3` menjalankan arsip di penyimpanan S3 lokal dengan indeks ClickHouse, dan
pemeriksanya membaca kembali melalui FDSN dataselect (`screamsim verify -fdsn`), sehingga yang diperiksa adalah data yang
diterima pengguna. Isi `PYMSEED_PYTHON` dengan Python yang memiliki ObsPy dan pymseed untuk pemeriksaan libmseed dan Python.

Pengujian integrasi basis data berjalan jika stack lokal aktif:

```sh
TEST_POSTGRES_URL=postgres://iam:iam-dev@localhost:15432/iam?sslmode=disable \
TEST_CLICKHOUSE_URL=http://localhost:18123 TEST_OPENFGA_URL=http://localhost:18060 make test
```

Pengujian yang memerlukan otorisasi (`internal/authz/authztest`) memakai store OpenFGA yang baru jika `TEST_OPENFGA_URL`
diisi. Jika tidak, dipakai evaluator di memori untuk model yang sama, yang diperiksa `internal/authz` terhadap setiap
pengujian model.

Pembangunan tidak memerlukan akses jaringan setelah cache modul Go dan paket npm tersedia.
