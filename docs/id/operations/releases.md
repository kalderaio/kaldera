<!-- Translated from ../../operations/releases.md version 2c27dd2154b8 -->

# Rilis

Platform memiliki satu versi, `X.Y.Z`, untuk semua layanan, konsol, dan image notebook; agen stasiun memiliki versinya
sendiri (`EDGE_VERSION`, dari tag `edge-vX.Y.Z`, diluncurkan oleh layanan fleet). Sebuah rilis adalah tag git
`vX.Y.Z`. Build dari `main` yang tidak diberi tag adalah `0.0.0-main.<sha>`; branch lain menghasilkan
`0.0.0-<branch>.<sha>`, dan working tree yang memiliki perubahan menambahkan `.dirty`.
`deploy/releases/release.py version` menampilkan versi checkout tersebut.

Image membawa keterangan tentang sumbernya, bukan rilisnya. Setiap image menyimpan commit asal build-nya dan hash
masukannya, yaitu SHA-256 atas setiap berkas yang masuk ke dalamnya beserta argumen build-nya: layanan Go melalui
`-ldflags -X` ke `platform/internal/version`, layanan Python dan konsol sebagai `KALDERA_COMMIT` dan `KALDERA_INPUTS`.
Rilis baru sampai ke pod saat pemasangan: komponen kustomize milik rilis itu mengisi `KALDERA_RELEASE=X.Y.Z` pada
setiap kontainer yang menjalankan image platform. Karena itu, image yang masukannya tidak berubah adalah image yang
sama, dengan digest yang sama, di rilis berikutnya.

Setiap layanan menjawab `GET /version` dengan `{release, commit, inputs}` dan menambahkan header `Kaldera-Release` dan
`Kaldera-Commit` pada `/readyz`. nginx milik konsol menulis `/version`-nya dari variabel lingkungan saat pod dimulai,
dan bagian Tentang di pusat bantuan mengambilnya. Layanan kesehatan membaca rilis-rilis tersebut (`HEALTH_SERVICES`
pada `/readyz`, `HEALTH_VERSION_SERVICES` pada `/version`). Layanan itu membuka insiden jika layanan-layanan
melaporkan rilis yang berbeda lebih lama daripada `HEALTH_SKEW_GRACE` (15 menit, cukup untuk pemutakhiran bertahap).
Image yang dibawa tanpa perubahan ke sebuah rilis melaporkan rilis itu dan tidak memicu apa pun; pod yang masih
memakai rilis sebelumnya setelah peluncuran akan memicu insiden. Layanan kesehatan boleh menjangkau setiap layanan itu
hanya pada port tempat `/version`-nya berada: `release.py health-policies` menulis kebijakan jaringan tersebut
(`deploy/k8s/base/network-policies/health-versions.yaml`) dari `HEALTH_VERSION_SERVICES`, dan `make check` gagal jika
keduanya berbeda.

## Isi sebuah rilis

Daftar image tidak ditulis secara manual. `release.py images` membaca setiap `kaldera/<name>` yang dirujuk
`deploy/k8s`, baik sebagai image kontainer maupun sebagai nilai env seperti `NOTEBOOKS_IMAGE` milik hub, lalu
menemukan cara membangun masing-masing: `deploy/images/<name>.Dockerfile`, `go.Dockerfile` untuk
`platform/cmd/<name>`, atau `python-app.Dockerfile` untuk layanan yang diizinkan masuk oleh `.dockerignore`-nya.
`make check` gagal jika ada image yang tidak memiliki resep, jika ada layanan Go, layanan Python, atau Dockerfile yang
tidak dipasang, jika rilis yang ditetapkan sebuah overlay tidak memuat setiap image, dan jika ada layanan dengan
Service HTTP yang tidak tercantum dalam probe versi layanan kesehatan (`deploy/releases/release_test.py`).

Sebuah rilis menulis `deploy/releases/vX.Y.Z.yaml`. Untuk setiap image dicatat digest, hash masukan, `built_in` (rilis
yang membangun image itu), dan `carried` (true jika rilis ini mengambil image itu tanpa perubahan dari rilis
sebelumnya). Komponen kustomize `deploy/releases/vX.Y.Z/kustomization.yaml` dibangkitkan dari manifes itu. Komponen
tersebut mengarahkan setiap `kaldera/<name>` ke `harbor.local/kaldera/<name>:<built_in>@sha256:...`, mengisi nilai env
yang menyebut sebuah image, dan mengisi `KALDERA_RELEASE` pada setiap kontainer platform. Jangan pernah mengedit
komponen itu: `release.py component deploy/releases/vX.Y.Z.yaml` menulisnya ulang, dan `make check` membandingkan
keduanya serta memeriksa bahwa setiap kontainer platform hasil render mendapat rilisnya. Manifes tanpa digest adalah
rilis yang direncanakan tetapi belum dibangun (`release.py plan X.Y.Z`); `bundle.sh` menolak mengekspornya.

Karena `KALDERA_RELEASE` ada di setiap templat pod, pemutakhiran memperbarui semua workload dengan pembaruan bertahap
seperti biasa. Pod dari image yang dibawa dimulai ulang tanpa menarik image: image itu sudah ada di node.

## Masukan dan membawa image dari rilis sebelumnya

Untuk setiap image, `release.py` menghitung hash tepat atas berkas-berkas yang memengaruhinya:

- Dockerfile dan `.dockerignore`-nya;
- untuk layanan Go: kode sumber dan berkas tertanam dari setiap paket workspace yang ditemukan `go list -deps` untuk
  perintahnya dalam build linux (berkas pengujian tidak termasuk), `go.mod` modul-modul tersebut, `go.work`, dan
  setiap modul lain sebagai path@version;
- untuk image lain: konteks build yang diizinkan masuk oleh `.dockerignore`-nya; untuk `python-app.Dockerfile`, hanya
  `services/<app>` milik aplikasi itu beserta SDK;
- argumen build-nya: registri image dasar dan indeks paket, `SOURCE_DATE_EPOCH`, dan platform-platformnya. Commit dan
  hash itu sendiri adalah label, bukan masukan.

`make release` membandingkan setiap hash dengan manifes rilis sebelumnya, yaitu rilis terbaru yang sudah dibangun
sebelum rilis ini di `deploy/releases`. Jika hash tidak berubah dan image-nya masih ada di registri image, digest-nya
dipakai kembali; jika tidak, image dibangun dan di-push. `make release-plan` menampilkan rencananya tanpa membangun:
satu baris per image dengan hash-nya dan `carry <release>` atau `build`. Beberapa contoh:

- Perubahan dokumentasi hanya memengaruhi konsol, yang memuat panduan di dalamnya, sehingga satu image dibangun.
- Perubahan pada `platform/internal/server` membangun ulang setiap layanan Go.
- Perubahan pada `services/asl` hanya membangun ulang asl.

Hash itu tidak mencakup tag image dasar maupun paket yang ditentukan pip dan npm saat build. Untuk mengambil image
dasar yang sudah ditambal, paksa pembangunan dengan `REBUILD=asl,console` atau `REBUILD=all`.

Build cukup dapat direproduksi sehingga masukan yang sama menghasilkan image yang sama. `SOURCE_DATE_EPOCH` bernilai
tetap, dan BuildKit menulis ulang stempel waktu layer ke nilai itu. Go membangun dengan `-trimpath` dan tanpa build
ID, dan tidak ada yang mencatat kapan sebuah build berjalan. Membawa image dari rilis sebelumnya tidak bergantung pada
hal ini, karena image yang dibawa tidak pernah dibangun ulang. Image Python masih dapat berbeda jika pip memilih paket
yang lebih baru dalam suatu rentang, dan SBOM serta provenance yang dilampirkan pada image yang di-push berbeda di
setiap build.

## Membuat rilis

Rilis dibuat dari sebuah host build. Dari `main`, atau dari `release/X.Y` untuk hotfix, dengan working tree yang
bersih:

```sh
git tag -s v1.4.0
make release-plan VERSION=1.4.0    # image mana yang dibangun dan mana yang dibawa
make release VERSION=1.4.0
```

`make release` membawa image dari rilis terdahulu yang paling baru di `deploy/releases`. Setiap image yang masukannya
berubah dibangun untuk linux/amd64 dengan buildx dan di-push ke `$REGISTRY/<name>:1.4.0` (`REGISTRY=...`, bawaannya
`ghcr.io/<owner>/kaldera`; `UPSTREAM=harbor` membangun dari mirror milik observatorium). Perintah ini menolak working
tree yang memiliki perubahan, dan `VERSION` harus cocok dengan tag pada `HEAD`. Image hanya dibawa dari rilis
sebelumnya yang di-push ke registri image yang sama dengan argumen build yang sama. `make images` membangun ke Docker
lokal tanpa push; `ONLY=ingest,asl,console` membangun beberapa saja.

`make release` kemudian menandatangani setiap image yang dibangunnya dengan kunci rilis dan memverifikasi setiap tanda
tangan terhadap `deploy/releases/cosign.pub` (lihat [Penandatanganan](#penandatanganan)); lokasi menolak mengimpor image yang
tidak ditandatangani. Image yang dibawa mempertahankan tanda tangan dari rilis yang membangunnya. Perintah ini
memeriksa bahwa penandatanganan dapat berjalan (cosign, kunci, kunci publik) sebelum membangun apa pun. Jika
penandatanganan gagal setelah push, `make release-sign VERSION=1.4.0` menandatangani lagi tanpa membangun ulang. Buat
commit untuk manifes baru di `deploy/releases`.

Sebelum memberi tag, jalankan pemeriksaan yang sama seperti saat pengembangan: `make check`, `make python-check`,
serta pemeriksaan tipe dan pengujian konsol.

Push tag ke GitHub menjalankan `.github/workflows/release.yml`, yang membangun setiap image dan tidak menerbitkan apa
pun. Ini menunjukkan bahwa rilis dapat dibangun di mesin yang bersih; yang melakukan push dan menandatangani adalah
`make release` di host build.

## Rilis patch

Rilis patch, `vX.Y.Z+1`, memperbaiki bug atau masalah keamanan pada rilis yang dijalankan di lokasi: kesalahan yang
akan dirasakan operator, kerentanan dalam kode kami, atau image dasar atau dependensi yang perlu diperbaiki (bangun
yang demikian dengan `REBUILD`). Rilis ini dibuat dari `release/X.Y` (lihat [Kanal dan
pemutakhiran](#kanal-dan-pemutakhiran)). Salah ketik dalam dokumentasi atau pesan bukan alasan untuk membuatnya;
perbaikan itu menunggu rilis minor berikutnya.

Rilis patch murah untuk dikirim: hanya image yang masukannya berubah yang dibangun, ditandatangani, dan dibawa
melintasi air gap. Namun, setiap lokasi tetap harus melakukan impor dan peluncuran semua workload, dan karena itulah
rilis patch hanya dipakai untuk perbaikan yang sungguh diperlukan.

Rilis yang hanya mengubah dokumentasi mengirimkan satu image. Misalkan `docs/` adalah satu-satunya perubahan sejak
1.4.0:

```sh
make release-plan VERSION=1.4.1
```

```text
access    sha256:80ba…  carry 1.4.0
alarms    sha256:8a1c…  carry 1.4.0
…
console   sha256:33a5…  build
…
```

Rilis itu hanya membangun dan menandatangani konsol. `v1.4.1.yaml` mencantumkan konsol dengan `built_in: "1.4.1"` dan
`carried: false`, dan setiap image lain dengan digest 1.4.0-nya, `built_in: "1.4.0"`, dan `carried: true`. Bundel
delta `--since v1.4.0` hanya berisi image konsol. Di lokasi, semua workload diperbarui ke `KALDERA_RELEASE=1.4.1`, dan
hanya image konsol yang ditarik.

## Yang dilihat operator

`GET /version` pada layanan mana pun, dan pada konsol di `/version`:

```json
{"release": "1.4.1", "commit": "3f2c9a1…", "inputs": "sha256:9e0d…"}
```

- `release` adalah rilis yang dijalankan lokasi itu. Nilainya sama di setiap layanan setelah peluncuran selesai, dan
  ini satu-satunya field yang dibandingkan layanan kesehatan.
- `commit` dan `inputs` mengidentifikasi build image. Layanan yang dibawa dari 1.4.0 menampilkan commit 1.4.0,
  sehingga commit berbeda antarlayanan, dan itu wajar. `built_in` di manifes menyebut rilis yang membangun setiap
  image, dan Harbor menyimpan image itu dengan tag tersebut.

Bagian Tentang di pusat bantuan menampilkan rilis dan commit konsol. Insiden perbedaan rilis dalam laporan kesehatan
berarti sebuah pod masih menjalankan rilis lain setelah `HEALTH_SKEW_GRACE`, misalnya Deployment yang peluncurannya
macet.

Kesehatan layanan → Versi (`/services/versions`) mencantumkan rilis dan commit setiap layanan serta kapan layanan itu
terakhir menjawab, dari `GET /v1/health/versions` milik layanan kesehatan (izin `health.platform.read`). Halaman itu
menyebut rilis platform dan berapa layanan yang menjalankannya, serta menandai setiap layanan sebagai terkini, dibawa
(image yang dibawa tanpa perubahan: rilis sama, build berbeda dari sebagian besar layanan), menyimpang, atau tidak
menjawab, dengan layanan yang berbeda di urutan teratas. Tab konsol yang terbuka memeriksa `/version` setiap lima
menit dan saat kembali mendapat fokus; setelah peluncuran, tab itu menawarkan muat ulang dan tidak memuat ulang
sendiri.

## Penandatanganan

Image ditandatangani dengan pasangan kunci cosign, bukan secara keyless. Tanda tangan keyless diperiksa terhadap
otoritas sertifikat Fulcio dan log transparansi Rekor milik Sigstore, yang harus di-mirror oleh lokasi yang air-gapped
(berupa trusted root yang terus dimutakhirkan); pasangan kunci diperiksa dengan satu berkas kunci publik. Kunci privat
tetap berada di host build, di luar repositori: `make release` membacanya dari `COSIGN_KEY` (berkas kunci) atau
`COSIGN_PRIVATE_KEY` (isinya), dan kata sandinya dari `COSIGN_PASSWORD`. Kunci publiknya adalah
`deploy/releases/cosign.pub`. Tanda tangan tidak diunggah ke log Rekor publik, karena itu akan memublikasikan nama dan
digest image dari repositori privat, sehingga setiap verifikasi memakai `--insecure-ignore-tlog=true`. Tanda tangan
memakai tata letak tag `.sig` milik cosign, yang dibawa oleh `cosign save` dan `cosign load` serta dikenali Harbor.

Untuk memverifikasi rilis secara manual dan luring dari sebuah bundel:

```sh
cosign verify --key deploy/releases/cosign.pub --insecure-ignore-tlog=true --local-image <bundle>/release/<name>
```

Buat pasangan kunci sekali saja dengan `cosign generate-key-pair` di direktori kosong, simpan `cosign.key` dan kata
sandinya di tempat yang aman di luar repositori, dan masukkan `cosign.pub` ke `deploy/releases` dengan sebuah commit.
Untuk merotasi kunci, buat pasangan baru, ganti kunci privat di host build dan `cosign.pub` dalam perubahan yang sama,
lalu buat rilis; rilis-rilis lama tetap diverifikasi dengan kunci lama dari tag masing-masing.

## Melintasi air gap

Pada host yang terhubung ke internet, memiliki cosign, dan sudah masuk ke GHCR dengan token yang dapat membaca
paket-paketnya:

```sh
deploy/mirror/bundle.sh --release v1.4.0 export /media/usb/kaldera-v1.4.0
```

Perintah ini menyimpan persis digest yang ada di manifes, beserta tanda tangan, SBOM, dan provenance-nya
(`cosign save`), ditambah manifesnya, lalu menulis `SHA256SUMS`. Bundel ini terlalu besar untuk GitHub Release
(beberapa GB dengan pemilih fase berbasis machine learning dan image notebook), sehingga setiap lokasi membuat
bundelnya sendiri dari manifes. Di dalam, setelah masuk ke Harbor:

```sh
deploy/mirror/bundle.sh import /media/usb/kaldera-v1.4.0 harbor.local
```

Impor memeriksa `SHA256SUMS`, lalu memverifikasi tanda tangan setiap image terhadap `deploy/releases/cosign.pub` dan
memastikan bahwa digest yang ditandatangani adalah digest di manifes. Hanya jika semua image lolos, image-image itu
di-push ke `harbor.local/kaldera/<name>:<built_in>` (`cosign load`, termasuk tanda tangannya).

Bawaannya adalah bundel penuh. Jika sebuah lokasi sudah menjalankan rilis sebelumnya, delta sudah cukup:

```sh
deploy/mirror/bundle.sh --release v1.4.1 --since v1.4.0 export /media/usb/kaldera-v1.4.1
```

Perintah ini hanya mengemas image yang digest-nya berbeda di antara kedua manifes, ditambah kedua manifes itu. Dengan
begitu, rilis patch yang hanya mengubah dokumentasi berupa satu image konsol, puluhan megabyte, bukan beberapa
gigabyte. Sebelum memuat apa pun, impor memeriksa bahwa Harbor sudah menyimpan setiap image lain dari v1.4.1 dengan
tanda tangan yang sah (`cosign verify` terhadap `harbor.local/kaldera/<name>@<digest>`). Jika ada yang tidak
ditemukan, impor ditolak dan image-image itu ditampilkan; impor dahulu rilis asalnya, atau bundel penuh v1.4.1.

Di Harbor, proyek `kaldera` mewajibkan tanda tangan: **Projects > kaldera > Configuration > Deployment security >
Cosign: Prevent unsigned images from being deployed**. Harbor kemudian menolak penarikan image mana pun di proyek itu
yang tidak memiliki tanda tangan cosign, sehingga image yang di-push tanpa melalui bundel tidak pernah sampai ke node.
Harbor memeriksa bahwa tanda tangan ada, bukan milik siapa tanda tangan itu; kuncinya diperiksa saat impor.

## Kanal dan pemutakhiran

Rilis bergerak melalui lokasi-lokasi secara berurutan: `main` masuk ke kluster dev pada setiap push; sebuah tag masuk
ke observatorium percontohan; setelah berjalan di sana tanpa insiden baru, rilis itu masuk ke observatorium lain dalam
gelombang yang masing-masing terdiri atas beberapa lokasi. Perbaikan untuk rilis yang sudah dipakai di lapangan
dikerjakan di `release/X.Y` (dicabangkan dari tag `vX.Y.0`), diberi tag `vX.Y.Z+1` di sana, dan digabungkan kembali ke
`main`.

Lokasi dimutakhirkan dengan mengubah satu baris. Setelah bundel diimpor, ubah rilis pada `components:` di overlay-nya
(misalnya `deploy/k8s/overlays/office/kustomization.yaml`) dari `../../../releases/v1.3.2` menjadi
`../../../releases/v1.4.0`, jalankan `make check`, dan push ke server Git lokasi itu. ArgoCD menjalankan migrasi lebih
dahulu, lalu [gelombang sinkronisasi](deployment.md#gelombang-sinkronisasi). Untuk kembali ke versi sebelumnya, batalkan commit itu dengan revert; image
rilis sebelumnya masih ada di Harbor. Rilis yang migrasinya mengubah skema sehingga tidak dapat dibaca rilis
sebelumnya menyatakan hal itu dalam catatan rilisnya, dan sebagai ganti kembali ke versi sebelumnya, masalahnya
diperbaiki dengan rilis yang lebih baru.

## Migrasi skema

Migrasi setiap layanan (`platform/internal/migrate`) adalah berkas SQL yang ditanam di dalam binernya,
`migrations/NNNN_name.sql`, bernomor dari 0001 tanpa nomor yang terlewat. Setiap berkas yang sudah diterapkan dicatat
di `schema_migrations` dengan SHA-256-nya; jika berkas yang sudah diterapkan berubah, layanan selalu menolak berjalan
(`ErrDrift`), sehingga kesalahan diperbaiki dengan migrasi baru. Tidak ada migrasi mundur (down migration).

Sebelum rilis produksi pertama, setiap layanan memiliki satu `0001_<service>.sql` yang membuat seluruh skemanya. Basis
data pengembangan yang dibuat dari berkas lama direset (`make stack-down`, lalu `make stack-up`), bukan dimigrasikan.

- **PostgreSQL:** satu migrator pada satu waktu (advisory lock per layanan); setiap migrasi berjalan dalam satu
  transaksi dengan `lock_timeout` 5 detik dan `statement_timeout` 10 menit, sehingga migrasi yang tidak memperoleh
  lock dibatalkan (rollback) dan tidak menahan lalu lintas. `-- migrate:no-transaction` adalah untuk pernyataan
  seperti `CREATE INDEX CONCURRENTLY`; pernyataan itu harus idempoten, karena setelah crash berkasnya dijalankan ulang
  dari awal.
- **ClickHouse:** berkas dan aturannya sama, tetapi tanpa transaksi atau lock: setiap migrasi harus dapat dijalankan
  ulang, dan migrasi hanya dijalankan dari satu proses (Job `projector-migrate`).
- **Perluas lalu ciutkan (expand and contract).** Sebuah rilis hanya menambahkan hal yang diabaikan rilis sebelumnya,
  sehingga biner sebelumnya tetap berjalan pada skema baru. Lint menolak yang berikut kecuali berkasnya memuat
  `-- migrate:allow <rule>` dengan alasan: `destructive` (`DROP`, `TRUNCATE`), `rename`, `rewrite`
  (`ALTER COLUMN ... TYPE`), `not-null-without-default`, `blocking-index` (`CREATE INDEX` tanpa `CONCURRENTLY`),
  `concurrently-in-transaction`, `non-idempotent` (`CREATE` atau `ADD COLUMN` tanpa `IF NOT EXISTS`). Menghapus
  sesuatu memerlukan dua rilis: berhenti memakainya, lalu hapus.
- **Menjalankannya.** Dalam pengembangan, layanan bermigrasi saat dimulai. Di produksi, sebuah Job PreSync menjalankan
  perintah `migrate` layanan itu lebih dahulu, dan Deployment berjalan dengan `<SERVICE>_MIGRATE=check`, yang menolak
  berjalan selama ada migrasi yang tertunda. Basis data yang lebih maju daripada binernya diterima oleh pemeriksaan
  itu, sehingga replika lama tetap berjalan selama peluncuran, tetapi biner yang lebih lama tidak pernah bermigrasi
  (`ErrAhead`). `iam migrate status` menampilkan migrasi yang sudah diterapkan, yang tertunda, yang lebih maju, dan
  yang berubah.

## Rilis konsol

Tab konsol yang terbuka tetap berfungsi melewati sebuah rilis. nginx menyajikan `index.html` dengan
`Cache-Control: no-cache` dan berkas ber-hash di bawah `/assets/` sebagai immutable selama satu tahun (berkas yang
tidak ada menghasilkan 404, bukan `index.html`). Jika tab yang dibuka sebelum rilis meminta chunk yang tidak lagi
dimiliki image baru, konsol memuat ulang halaman satu kali pada URL yang sama. Konsol tidak memuat ulang lagi dalam 30
detik, sehingga gangguan yang sebenarnya menampilkan kesalahan dan tidak berputar tanpa henti.
