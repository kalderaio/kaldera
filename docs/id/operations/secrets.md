<!-- Translated from ../../operations/secrets.md version debf2200be87 -->

# Rahasia, kunci, dan otorisasi di dalam kluster

Tidak ada nilai rahasia di Git. Satu-satunya kredensial di repositori adalah kredensial pengembangan di
`deploy/local/config`, dan produksi menolaknya (lihat di bawah). Rahasia disimpan di OpenBao dan sampai ke pod sebagai
Secret Kubernetes melalui External Secrets.

## OpenBao dan External Secrets

OpenBao berjalan di namespace `openbao` dengan 3 replika dan penyimpanan Raft (`deploy/gitops/apps/openbao.yaml`).
Rahasia berada di engine KV v2 yang di-mount di `kaldera/`. External Secrets membacanya melalui ClusterSecretStore
`openbao` (`deploy/secrets/stores.yaml`), yang masuk dengan autentikasi Kubernetes sebagai peran `external-secrets`.

`deploy/secrets/external-secrets.yaml` mendeklarasikan setiap ExternalSecret. Sebagian besar disegarkan setiap jam;
kunci publik IAM disegarkan setiap 5 menit. Dua store lain membaca Secret di dalam kluster: `rook-ceph-users` menyalin
kunci pengguna penyimpanan objek dari Rook, dan `strimzi` menyalin sertifikat pengguna Kafka dari Strimzi. Profil
OpenStack (`deploy/openstack/secrets`) menghilangkan store Rook dan sebagai gantinya membaca kunci penyimpanan objek
dari OpenBao di `objectstore/<consumer>`, ditambah kredensial cloud di `openstack/cloud`.

Path KV utama:

| Path | Isi | Dipakai oleh |
|---|---|---|
| `postgres/<service>` | kata sandi basis data layanan | CloudNativePG (peran terkelola) dan layanan itu |
| `platform/<service>-token`, `platform/<service>-service-token` | token layanan IAM milik layanan itu | layanan yang memanggil layanan lain |
| `iam/signing-private-key`, `iam/signing-public-keys` | kunci penandatangan token dan JWKS-nya | hanya IAM; setiap layanan |
| `iam/mfa-key` | 32 byte acak (hex) untuk menyegel rahasia TOTP, menjadi kunci hash kode pemulihan, dan menyegel jejak audit | hanya IAM |
| `clickhouse/*` | pengguna ClickHouse dan bucket tingkat dingin (cold tier) | ClickHouse dan kliennya (projector, wavearchive, fdsnws, dataapi, qc, health) |
| `openfga/preshared-key` | kunci klien OpenFGA | setiap layanan yang memeriksa izin |
| `pki/region-ca` | CA internal wilayah | layanan yang memverifikasi TLS internal, seperti TLS penyimpanan objek |
| `platform/assistant-service-token`, `platform/assistant-provider` | token layanan IAM milik asisten (hanya dipakai untuk meminta token yang didelegasikan kepada IAM), dan kunci penyedia modelnya: kunci Claude API atau token server model setempat, hanya di lokasi yang mengaktifkan penyedia | asisten ([Asisten AI](../analysis/assistant.md)) |
| `platform/*` (kunci lain) | kunci enkripsi dan kredensial penyedia: video langsung, siaran, perutean peringatan, kunci rilis armada, akses jarak jauh | layanan pemiliknya |
| `federation/<region>` | sertifikat MirrorMaker 2 | wilayah nasional |

## Kredensial pengembangan ditolak di produksi

Dengan `KALDERA_ENV=production`, layanan menolak berjalan jika URL basis data, kata sandi ClickHouse, kata sandi
bootstrap, token perangkat, atau token federasi terlihat seperti kredensial pengembangan yang ada di repositori
(mengandung `dev-`, `-dev`, `kaldera-dev`, atau `iam-dev`). Di produksi, ingest dan dataapi juga menolak berjalan
tanpa inventaris aliran dari registri.

Token statis (`TOKENS_FILE`, yaitu `tokens.json` untuk pengembangan) hanya untuk pengembangan. Dengan
`KALDERA_ENV=production`, layanan tidak membaca satu pun token statis dan menolak berjalan jika `TOKENS_FILE` diisi,
atau jika tidak memiliki kunci publik IAM (`SIGNING_PUBLIC_KEYS_FILE` atau `AUTH_KEYS_URL`). Setiap principal di
produksi, baik orang, layanan, maupun perangkat, memakai token yang diterbitkan IAM.

## Token layanan

Token sebuah layanan diterbitkan oleh IAM, bukan ditulis secara manual. Pemilik platform menerbitkannya di aplikasi
Akses pada konsol (Token layanan, jenis layanan, subjek seperti `qc` atau `stations-reader`), memberikan akses yang
diperlukan kepada subjek itu, dan menyimpan token tersebut di path `platform/...` milik layanan itu di OpenBao. Token
dapat dilihat daftarnya dan dicabut di halaman yang sama; lihat [Autentikasi dan otorisasi](../architecture/auth.md).

## OpenFGA di dalam kluster

OpenFGA (`deploy/k8s/base/openfga`, image `docker.io/openfga/openfga` dengan versi yang ditetapkan di lock mirror)
memutuskan setiap izin. OpenFGA menjalankan dua replika tanpa state di `kaldera-platform` serta menyimpan model dan
relasinya di basis data `openfga` pada kluster CloudNativePG (peran `openfga`, kata sandi di `postgres/openfga` di
OpenBao). Klien menunjukkan kunci yang dibagikan sebelumnya (pre-shared key), di `openfga/preshared-key` (properti
`key`), yang di-mount dari `openfga-preshared-key`. Di dalam aplikasi platform:

1. `openfga-migrate` (PreSync) memigrasikan skema OpenFGA;
2. Deployment dan Service aktif pada gelombang sinkronisasi -2;
3. `openfga-bootstrap` (hook Sync pada gelombang -1, menjalankan `iam authz bootstrap`) membuat store `kaldera` dan
   menulis model rilis ini jika store itu belum memilikinya;
4. layanan-layanan diluncurkan. Setiap layanan mencari model yang isinya sama dengan modelnya sendiri, sehingga
   replika dari rilis sebelumnya tetap mengevaluasi modelnya sendiri sampai digantikan.

Setiap pod platform boleh menjangkau OpenFGA pada port 8080 (`egress-openfga`, `ingress-openfga-from-platform`).
Layanan yang dikonfigurasi dengan `AUTHZ_URL=http://openfga:8080` dan `AUTHZ_TOKEN_FILE` melaporkan OpenFGA dalam
status kesiapannya, dan menolak setiap pemeriksaan izin selama tidak dapat menjangkaunya. Pemberian akses untuk
administrator pertama ditulis oleh IAM dengan akun bootstrap; semua akses lain diberikan melalui binding IAM.

### Kunci penandatangan token

IAM menandatangani setiap token dengan kunci privat Ed25519 yang hanya di-mount oleh IAM (`iam-signing-private-key`,
`IAM_SIGNING_PRIVATE_KEY_FILE`). Setiap layanan, termasuk IAM, me-mount kunci publik (`iam-signing-public-keys`,
berkas JWKS, `SIGNING_PUBLIC_KEYS_FILE`) dan memverifikasi token secara luring. Layanan dapat memverifikasi token
tetapi tidak dapat membuatnya. IAM juga menyajikan kunci publik di `GET /v1/keys`. Layanan membaca ulang berkas yang
di-mount itu setiap menit, sehingga kunci yang ditambahkan ke OpenBao sampai ke layanan tanpa memulai ulang, setelah
penyegaran External Secrets (5 menit) dan sinkronisasi kubelet. `AUTH_KEYS_URL` membuat layanan juga memeriksa
endpoint IAM secara berkala; URL itu harus https, atau http pada alamat loopback, karena kunci yang diambil darinya
dapat menandatangani token. Kluster tidak mengisi variabel ini.

Token (format v1) berbentuk `base64url(claims).v1.kid.base64url(signature)`, dengan tanda tangan atas semua yang ada
sebelum titik terakhir; id kunci menyebut kunci publik yang memverifikasinya. Token yang ditandatangani dengan kunci
yang tidak ada di antara kunci publik akan ditolak.

**Rotasi**:

1. Publikasikan: simpan kunci yang berlaku saat ini (`curl https://<iam>/v1/keys > public-keys.json`, atau nilainya di
   OpenBao), lalu `iam keys generate next.pem public-keys.json` menambahkan kunci publik baru di samping kunci yang
   sudah ada. Simpan berkas itu di `iam/signing-public-keys` dan tunggu sampai setiap layanan memilikinya (10 menit;
   `kubectl annotate externalsecret iam-signing-public-keys force-sync=$(date +%s) --overwrite` melewati waktu tunggu
   External Secrets).
2. Tandatangani: simpan `next.pem` di `iam/signing-private-key` dan mulai ulang IAM
   (`kubectl rollout restart deployment/iam`) setelah secret itu tersinkron. Hapus `next.pem` lokal.
3. Pensiunkan: setelah setiap token yang ditandatangani dengan kunci lama kedaluwarsa atau diterbitkan ulang (8 jam
   untuk sesi masuk; token layanan dan perangkat yang terbit sebelum langkah 2, termasuk token stasiun yang tidak
   pernah kedaluwarsa, harus diterbitkan ulang lebih dahulu), hapus kunci lama dari `public-keys.json` dan simpan lagi
   berkas itu. Kunci yang mungkin telah bocor dipensiunkan seketika, dengan menerima bahwa token-tokennya berhenti
   berfungsi.

### Faktor kedua dan akun darurat (break-glass)

Kunci MFA milik IAM (`iam/mfa-key`, properti `key`, di-mount dari `iam-mfa-key` sebagai `IAM_MFA_KEY_FILE`) dibuat
sekali dengan `openssl rand -hex 32`; IAM menolak berjalan tanpanya. Kunci ini tidak dapat dirotasi di tempat: jika
hilang atau diganti, semua aplikasi autentikator dan kode pemulihan tidak dapat dipakai lagi (passkey tetap
berfungsi), dan setiap orang yang hanya memiliki keduanya harus direset. Entri lama di jejak audit pun tidak
lagi cocok dengan [segelnya](../architecture/auth.md#segel); terima dengan `iam audit accept`. Cadangkan kunci ini bersama OpenBao. Passkey
memerlukan `IAM_WEBAUTHN_RP_ID` dan `IAM_WEBAUTHN_ORIGINS`, yaitu host konsol dan origin https-nya, di overlay lokasi;
mengganti nama host konsol membuat semua passkey tidak berlaku.

**Kehilangan faktor.** Orang tersebut memakai kode pemulihan, lalu menyiapkan faktor baru dan mengganti kode-kodenya
di profilnya. Jika tidak punya kode, administrator memastikan identitas orang itu melalui jalur lain (bertemu langsung
atau menelepon balik ke nomor yang sudah dikenal), lalu mereset faktor keduanya di halaman orang itu di aplikasi
Akses. Reset itu dicatat dalam audit sebagai `mfa.reset`; tinjau catatan tersebut setiap minggu.

**Lupa kata sandi.** Dengan cara yang sama, administrator memastikan identitas orang itu, lalu mengatur ulang kata
sandinya di halaman orang itu dan memberikan kata sandi sementaranya secara langsung atau lewat telepon, bukan email.
Jika akun mungkin dikuasai orang lain, nonaktifkan dulu, cabut sertifikat SSH orang itu di Akses jarak jauh, lalu
aktifkan lagi setelah pengaturan ulang. Tinjau juga catatan `password.reset` setiap minggu.

**Akun darurat (break-glass).** Setiap instalasi menyimpan dua akun administrator yang bukan akun harian siapa pun,
untuk keadaan ketika semua administrator kehilangan faktornya atau kebijakan IAM membuat orang tidak dapat masuk di
tengah krisis:

1. Buat `breakglass-1@<site>` dan `breakglass-2@<site>` dan beri keduanya binding `owner` pada
   platform. Masuk ke masing-masing akun dengan kata sandi sementaranya dalam 72 jam, lalu buat kata sandi acak yang
   panjang.
2. Daftarkan dua kunci perangkat keras (FIDO2, seperti YubiKey) pada masing-masing akun sebagai passkey, tanpa
   aplikasi autentikator; cetak kode pemulihannya.
3. Segel kata sandi setiap akun, satu kuncinya, dan kode pemulihannya di dalam amplop; simpan amplop-amplop itu di dua
   brankas terpisah (observatorium dan kantor wilayah), dan kunci kedua masing-masing pada kepala observatorium.
4. Pemakaian: dua orang membuka sebuah amplop, masuk, melakukan seperlunya saja (mereset faktor seorang administrator,
   melonggarkan kebijakan), dan mencatat alasannya di buku log. Setelah itu ganti kata sandinya di profil akun itu, tinjau jejak audit
   (`actor` adalah akun darurat itu), dan segel kembali.
5. Uji kedua akun setiap triwulan, dan setiap kali host konsol berubah, karena perubahan itu membuat passkey tidak
   berlaku.

Aplikasi eksternal yang terdaftar di IAM dikenali oleh setiap layanan yang memeriksa token aplikasi, dengan satu token
layanan IAM untuk `service:apps-reader` (tidak memerlukan pemberian akses). Setelah IAM aktif, terbitkan token itu
sekali dari Identitas & akses di konsol (Token layanan, jenis layanan, subjek `apps-reader`) dan simpan di
`platform/iam-apps-reader-token` (properti `token`); External Secrets me-mount-nya dari `iam-apps-reader-token`.
Selama token itu belum ada, token aplikasi eksternal ditolak; aplikasi bawaan tidak terpengaruh.

Setiap layanan menambahkan perubahannya ke jejak audit dengan satu token layanan IAM untuk `service:audit-writer` (tidak
memerlukan pemberian akses). Terbitkan dengan cara yang sama (subjek `audit-writer`) dan simpan di
`platform/iam-audit-writer-token` (properti `token`); External Secrets me-mount-nya dari `iam-audit-writer-token`.
Selama token itu belum ada, dan ketika masa berlakunya habis, layanan menyimpan entrinya di memori dan memberi
peringatan di lognya. Ganti token sebelum masa berlakunya habis; layanan membaca ulang berkasnya untuk setiap kiriman,
sehingga tidak ada yang perlu dimulai ulang. Pemegang token dapat menambahkan entri atas nama layanan mana pun, tetapi
tidak dapat membaca, mengubah, atau menghapusnya.
