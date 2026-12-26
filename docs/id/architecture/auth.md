<!-- Translated from ../../architecture/auth.md version 7633d1e1d872 -->

# Identitas dan otorisasi

Dari siapa sebuah permintaan berasal, dan bagaimana platform memutuskan apa yang boleh dilakukannya.

## Principal

Setiap permintaan membawa satu principal, dan setiap catatan audit menyebutkannya:

- `user:<email>`: seseorang yang masuk ke IAM (beserta aplikasi konsol yang bertindak atas namanya melalui pertukaran
  token, dan layanan yang bertindak atas namanya dengan token delegasi);
- `group:<id>`: para anggotanya, dengan batas akhir opsional untuk setiap keanggotaan;
- `service:<name>`: aplikasi atau layanan platform yang bertindak atas namanya sendiri;
- `device:<id>`: agen sebuah stasiun atau sebuah gateway, dengan bearer token atau dengan sertifikat perangkat X.509
  miliknya.

Token menyebutkan principal (`sub`, `kind`), waktu kedaluwarsanya, dan sebuah id untuk pencabutan, tetapi tidak memuat
apa pun tentang izin. IAM (`platform/cmd/iam`, PostgreSQL) menandatanganinya dengan Ed25519, dan layanan
memverifikasinya secara lokal dengan kunci publik IAM, sehingga sebuah permintaan tidak pernah memanggil IAM. Token
pengguna berlaku 8 jam. Token layanan berlaku satu tahun kecuali diminta lain; IAM mencatat setiap token layanan yang
diterbitkannya, tetapi tidak pernah menyimpan tokennya sendiri. Kata sandi disimpan sebagai hash bcrypt, dan proses
masuk menjawab kata sandi yang salah, pengguna yang tidak dikenal, dan alamat yang salah format dengan cara yang sama,
dalam waktu yang sama. Setelah 10 kali gagal masuk untuk satu alamat email, atau 100 kali dari satu alamat klien, dalam
15 menit, proses masuk menjawab 429 dengan `Retry-After` sebelum memeriksa kata sandi apa pun (penghitungnya terpisah di
setiap replika). Setiap perubahan pada pengguna, pemberian akses, dan token masuk ke jejak audit IAM beserta pelakunya.
Jika belum ada pengguna, administrator pertama dibuat dari `IAM_BOOTSTRAP_EMAIL` dan `IAM_BOOTSTRAP_PASSWORD`.

**Token layanan dapat dicabut.** Admin melihat daftar token layanan yang sudah diterbitkan dengan
`GET /v1/service-tokens` milik IAM (tidak pernah tokennya sendiri) dan mencabut salah satunya dengan
`DELETE /v1/service-tokens/{id}` (idempoten, diaudit sebagai `token.revoke`). `GET /v1/revocations` memuat daftar id
token yang dicabut dan belum kedaluwarsa; endpoint ini tidak memerlukan kredensial, karena sebuah id tidak berguna tanpa
tokennya. Setiap layanan yang memiliki `AUTH_REVOCATIONS_URL` mengambil daftar itu setiap 30 s dan menolak token-token
tersebut; ketika IAM tidak dapat dihubungi, daftar terakhir tetap berlaku. Dengan demikian token layanan yang bocor
diblokir dalam 30 s tanpa mengganti kunci penandatangan.

**Sesi seseorang dapat diakhiri.** IAM mencatat setiap proses masuk beserta waktu, metode, alamat klien, dan browsernya,
lalu menaruh id-nya (`sid`) di dalam token. Token yang diperbarui, yang ditukar untuk sebuah aplikasi, dan yang
didelegasikan ke sebuah layanan membawa id yang sama. Administrator melihat di mana seseorang sedang masuk pada halaman
orang itu di aplikasi Akses, lalu mengakhiri satu sesi atau semuanya (`GET` dan `DELETE /v1/users/{email}/sessions`,
diaudit sebagai `session.revoked`). Keluar dari konsol juga mengakhiri sesi. IAM langsung menolak sesi yang sudah
berakhir; layanan lain menolaknya dalam 30 s, melalui daftar pencabutan yang sama. Sesi milik akun yang dinonaktifkan
atau kedaluwarsa masuk ke daftar itu tanpa perlu diakhiri siapa pun. Aliran peristiwa dan gelombang yang sedang terbuka
ikut berhenti. Gambar kamera yang sudah diputar terus berjalan sampai ditutup. Mengakhiri sesi tidak mengubah kata
sandi: orang itu dapat masuk lagi kecuali akunnya dinonaktifkan atau kata sandinya diatur ulang. Sesi yang kedaluwarsa dihapus saat siapa pun masuk berikutnya.

Setelah pemutakhiran yang menambahkan sesi, semua orang harus masuk sekali lagi: IAM menolak proses masuk yang belum
memiliki sesi.

**Akun dapat dinonaktifkan.** Administrator melakukannya di halaman orang itu (`PUT /v1/users/{email}` dengan
`disabled: true`, diaudit sebagai `user.disable`). Tindakan ini langsung mengakhiri sesi orang itu dan menolak proses
masuknya; peran, grup, riwayat, dan jadwal tugasnya tidak berubah. Penonaktifan tidak pernah menunggu faktor kedua,
sehingga akun yang dicuri dapat segera dihentikan; pengaktifan memerlukannya (`user.enable`) dan tidak menghidupkan lagi
sesi lama. Tidak ada orang yang dapat menonaktifkan akunnya sendiri. Sertifikat SSH yang sudah diterbitkan tetap berlaku
sampai kedaluwarsa atau dicabut di Akses jarak jauh.

**Kata sandi.** Setiap orang mengubah kata sandinya sendiri di profilnya (`PUT /v1/me/password`) dengan memasukkan kata
sandi saat ini; sesinya yang lain berakhir. Administrator tidak pernah memilihkan kata sandi untuk orang lain: akun
baru (`POST /v1/users`) dan pengaturan ulang (`POST /v1/users/{email}/password/reset`) mengembalikan kata sandi sementara
yang acak, ditampilkan satu kali. Pengaturan ulang juga mengakhiri sesi orang itu. Kata sandi sementara berlaku 72 jam dan hanya membuka langkah untuk membuat kata
sandi sendiri (`mfa: password` saat masuk, lalu `POST /v1/auth/password`); setelah itu faktor kedua diminta seperti
biasa. Jika masa berlakunya habis sebelum dipakai, kata sandi orang itu perlu diatur ulang. Semuanya diaudit sebagai
`user.create`, `password.reset`, dan `password.change`, tidak pernah beserta kata sandinya. Kata sandi administrator
pertama (bootstrap) adalah yang dikonfigurasi, bukan kata sandi sementara.

**Token stasiun boleh tidak pernah kedaluwarsa.** Stasiun di puncak mungkin tidak dikunjungi selama bertahun-tahun,
sehingga IAM dapat menerbitkan token perangkat (`device:<station>`) tanpa waktu kedaluwarsa; token lain berlaku 1 hari
sampai 5 tahun. Setiap layanan yang memverifikasi token menerima token tanpa waktu kedaluwarsa hanya jika token itu
adalah token perangkat yang dapat dicabut untuk satu stasiun (`signedtoken.NeverExpires`). IAM mencatat waktu
kedaluwarsanya sebagai 9999-12-31, sehingga token yang dicabut tetap ada di daftar pencabutan untuk selamanya, dan
pencabutan adalah satu-satunya cara menariknya. Mendaftarkan stasiun di halaman agen aplikasi Stasiun akan membuat
tempatnya jika diperlukan, menerbitkan token seperti itu, dan menampilkannya satu kali bersama pengaturan agen; stasiun
tersebut masuk ke daftar stasiun dalam 30 s.

**Orang.** Setiap orang mengatur sendiri nama tampilannya (`PATCH /v1/me`) dan fotonya (`PUT /v1/me/avatar`). IAM
membaca isi foto (JPEG atau PNG, paling besar 5 MB dan 8000 piksel per sisi), memotongnya menjadi bujur sangkar di
bagian tengah, mengubah ukurannya menjadi 256 piksel, dan mengodekannya ulang sebagai JPEG, sehingga tidak ada metadata
yang tersisa. Foto hanya disajikan kepada sesi pengguna; administrator dapat menghapus foto, tetapi tidak dapat
memasangnya. Akun dapat memiliki batas akhir (`expires_at`): setelah itu orang tersebut tidak dapat masuk dan tokennya
tidak diperpanjang. IAM mencatat peringatan di log untuk setiap akun dan keanggotaan grup yang berakhir dalam 7 hari,
dan `GET /v1/users?expiring_within=7d` memuat daftar akunnya.

**Sertifikat perangkat.** Sertifikat X.509 sebuah perangkat memuat URI SAN `spiffe://kaldera/device/<id>` (Common Name
menjadi cadangannya) dan mengautentikasi tepat sebagai `device:<id>`: perangkat itu boleh mengunggah sebagai produsen
tersebut serta melaporkan heartbeat dan statusnya sendiri. cert-manager menerbitkannya dari `kaldera-device-ca`, yaitu
CA perantara di bawah `kaldera-internal-ca` yang hanya menandatangani sertifikat klien perangkat; sertifikat ini berlaku
90 hari dan diperbarui 30 hari sebelum kedaluwarsa. ingest dan device hanya memercayai CA perangkat untuk sertifikat
klien, sehingga sertifikat layanan tidak pernah dapat bertindak sebagai perangkat. Keduanya mempertahankan listener
biasa untuk pemanggil di dalam kluster dan menambahkan listener mutual TLS (`<SERVICE>_MTLS_ADDR`, port 8443) yang
dibuka ke LAN kantor hanya untuk host gateway ([deployment.md](../operations/deployment.md)); sertifikat yang tidak ada
atau berasal dari CA lain ditolak saat handshake, dan sertifikat server yang diperbarui dimuat tanpa memulai ulang
layanan. `AUTH_CERT_ONLY_DEVICES` (pola seperti `gw-*`) menghapus cakupan `device:` dari bearer token perangkat yang
cocok, sehingga token gateway yang bocor tidak dapat dipakai untuk mengunggah. Gateway membaca `GATEWAY_TLS_CERT`,
`GATEWAY_TLS_KEY`, dan `GATEWAY_TLS_CA`, lalu memuat ulang pasangan sertifikat dan kuncinya ketika berkasnya berubah;
`scripts/pki/export-device-cert.sh` menyalin pasangan yang diperbarui ke host gateway. Kode bersamanya ada di
`shared/devicetls`.

## Faktor kedua

**Metode.** Orang membuktikan faktor kedua dengan passkey (WebAuthn: autentikator bawaan platform seperti Touch ID atau
Windows Hello, atau kunci perangkat keras) sebagai metode utama, atau dengan aplikasi autentikator (TOTP, RFC 6238)
sebagai metode cadangan. Sepuluh kode pemulihan ditampilkan satu kali ketika faktor pertama disiapkan dan dapat diganti
dari profil. Tidak ada kode melalui email atau SMS: keduanya rentan terhadap phishing, dan email atau jaringan telepon
mungkin terputus saat erupsi. Passkey tidak memerlukan layanan luar, sehingga tetap berfungsi di jaringan yang
terisolasi (air-gapped); relying party-nya adalah nama host konsol (`IAM_WEBAUTHN_RP_ID`, melalui HTTPS dengan CA
internal, diatur di overlay lokasi), dan passkey yang dibuat untuk host lain ditolak. Tanpa pengaturan itu, hanya
aplikasi autentikator yang ditawarkan.

**Penyimpanan.** Baris passkey memuat kunci publik, penghitung tanda tangan, dan penanda cadangan, tanpa sesuatu yang
rahasia; penghitung yang bergerak mundur ditolak karena mungkin berasal dari kloning. Rahasia TOTP disegel dengan
AES-256-GCM memakai kunci yang diturunkan dari kunci MFA milik IAM (`IAM_MFA_KEY_FILE`, dari OpenBao) dan terikat pada
baris orang tersebut. Kode pemulihan disimpan sebagai hash HMAC-SHA-256 dengan kunci lain yang diturunkan dari kunci
yang sama, sehingga salinan basis data saja tidak membuka keduanya. Kode, rahasia, dan tiket masuk tidak pernah ditulis
ke log atau ke jejak audit.

**Kebijakan.** Nilai `security.mfa` di pengaturan platform adalah `optional` (bawaan) atau `required` untuk semua orang.
Apa pun nilainya, faktor kedua diwajibkan bagi administrator dan pemegang izin berdampak tinggi: menerbitkan VONA
(`aviation.notices.send`), peringatan publik dan panggilan (`broadcast.messages.send`, `broadcast.pages.send`),
menerbitkan tingkat aktivitas (`events.assessments.review` pada katalog utama), administrasi IAM dan pengaturan, serta
akses jarak jauh (`access.certificates.create` pada target mana pun). Orang yang diwajibkan memilikinya tidak dapat
menghapus faktor terakhirnya.

**Proses masuk.** `POST /v1/auth/login` memeriksa kata sandi. Tanpa faktor kedua (dan jika tidak diwajibkan), endpoint
ini mengembalikan token. Jika ada faktor kedua, endpoint ini mengembalikan tiket (10 menit, 5 percobaan) beserta
metodenya; `POST /v1/auth/mfa/verify` dengan tiket itu dan sebuah asersi passkey, kode TOTP, atau kode pemulihan
mengembalikan token. Orang yang wajib memakai MFA tetapi belum memilikinya mendapat tiket pendaftaran, lalu menyiapkan
passkey atau aplikasi autentikator dengan tiket itu sebelum token apa pun diterbitkan. Kode TOTP diterima dengan selisih
30 detik ke dua arah, dan setiap langkah waktu hanya diterima sekali. Faktor kedua yang salah dihitung per orang: 10
kali dalam 15 menit menghasilkan 429.

**Token dan verifikasi ulang (step-up).** Token pengguna memuat `amr` (RFC 8176: `pwd`, lalu `mfa` dan `hwk`, `otp`,
atau `rcv`) dan `auth_time`. Token aplikasi hasil pertukaran menyalin keduanya dari proses masuk asalnya, dan
perpanjangan token mempertahankannya. Tindakan kritis memerlukan faktor kedua dari 10 menit terakhir, yang diperiksa
secara lokal oleh layanan dari token (`auth.RequireRecentMFA`), tanpa memanggil IAM:

| Layanan | Rute |
|---|---|
| aviation | `POST /v1/notices/{id}/send` |
| broadcast | `POST /v1/broadcasts/{id}/send`, `POST /v1/pages` |
| events | `POST /v1/assessments/{id}/publish`, `POST /v1/assessments/{id}/withdraw` |
| access | `POST /v1/access/ssh-certificates`, `POST /v1/access/station-sessions` |
| iam | `PUT`/`DELETE /v1/bindings`, `POST /v1/presets/{id}/apply`, `PUT /v1/groups/{id}/members`, `POST /v1/groups` dan `PUT /v1/groups/{id}` dengan anggota, `POST /v1/users` dengan binding, `PUT /v1/users/{email}` yang mengaktifkan akun, `POST /v1/users/{email}/password/reset`, `DELETE /v1/users/{email}/mfa`, `PUT /v1/me/password` jika sudah memiliki faktor, `PUT /v1/settings` yang mengubah `security`, serta menambah atau menghapus faktor milik sendiri jika sudah ada satu faktor |

Setiap operasi ini ditandai `x-step-up: true` dalam kontrak OpenAPI layanannya, termasuk jika verifikasi ulang hanya
diminta untuk sebagian permintaan. Daftar itulah yang dibaca alat lain (contractgen memeriksa bahwa hanya operasi yang
mengubah sesuatu, dengan izin yang dikenal, yang memuat tanda itu), dan pengujian setiap layanan memeriksa bahwa rute
yang diminta verifikasi ulang oleh kodenya persis sama dengan rute yang ditandai kontraknya.

Tanpa faktor kedua yang baru, rute tersebut menjawab 403 dengan `code: mfa_required` dan
`WWW-Authenticate: Bearer error="insufficient_user_authentication", max_age=600` (RFC 9470), tidak pernah 401, yang akan
mengakhiri sesi konsol. Konsol kemudian meminta passkey atau kode (`POST /v1/auth/mfa/verify` dengan token pengguna:
sesi yang sama dengan `auth_time` baru), menukar ulang token aplikasi, dan mencoba ulang satu kali. Token layanan, token
perangkat, dan token statis bukan milik orang, sehingga lolos dari pemeriksaan ini.

**Token delegasi.** Layanan yang bertindak atas nama orang yang memakai aplikasinya, seperti `service:assistant`,
menukar token orang tersebut yang sudah dipertukarkan untuk aplikasi itu dengan token delegasi:
`POST /v1/tokens:delegate` dengan token layanannya sendiri dan `{subject_token, ttl_seconds}`. Hanya layanan yang diberi
`delegator` pada `app:<id>` yang boleh melakukannya (izin `iam.tokens.delegate`; pemberian akses yang eksplisit, tidak
pernah tersirat dari sebuah peran), dan hanya selama token layanannya belum dicabut, aplikasinya aktif, serta akun orang
itu aktif dan boleh membuka aplikasi tersebut. Token itu (`kind: delegated`) menyebutkan orangnya (`sub`, sehingga
principal-nya adalah `user:<email>`), aplikasinya (`aud`), dan layanannya (`act`), berlaku 5 menit secara bawaan dan
paling lama 15 menit, tidak pernah melewati masa berlaku token yang ditukarkan, dan diaudit sebagai `token.delegate`.
Setiap pemeriksaan dengan token ini dibatasi pada apa yang dideklarasikan aplikasi, sama seperti token hasil pertukaran.
Token ini tidak pernah memuat `amr` atau `auth_time` (pemverifikasi menolak token delegasi yang memuatnya), sehingga
`RecentMFA` selalu bernilai salah untuknya: setiap operasi yang meminta verifikasi ulang menolaknya dengan 403, melalui
`mfa_required` atau lebih awal jika operasi itu hanya menerima proses masuk orang itu sendiri atau tidak pernah menerima
token aplikasi, apa pun faktor kedua yang diberikan orang tersebut. Token ini tidak dapat dipertukarkan, didelegasikan
lagi, diperpanjang, atau dipakai untuk mengelola IAM. Token hasil pertukaran tidak berubah dan mempertahankan `amr` dan
`auth_time` dari proses masuk.

**`via` dalam audit.** Catatan audit menyebutkan principal sebagai `by`, dan layanan yang bertindak sebagai `via` jika
token delegasi dipakai, sehingga perubahan melalui asisten terbaca `by user:ana@… via service:assistant`. Baris log
audit layanan mengambil keduanya dari token (`auth.Token.AuditWho`); jejak audit IAM memiliki kolom `via`, yang dapat
disaring dengan `GET /v1/audit?via=` ([Jejak audit](#jejak-audit)).

**Pemulihan.** Orang yang kehilangan semua faktornya memakai kode pemulihan. Jika itu tidak mungkin, administrator
mengatur ulang faktor keduanya di aplikasi Identitas & akses (`DELETE /v1/users/{email}/mfa`, yang memerlukan faktor
kedua yang baru dari administrator itu sendiri, diaudit sebagai `mfa.reset`); orang tersebut menyiapkannya lagi saat
masuk berikutnya. Setiap pendaftaran, penghapusan, pembuatan ulang, pemakaian kode pemulihan, dan verifikasi ulang
diaudit (`mfa.*`), sedangkan proses masuk diaudit sebagai `session.created` beserta metodenya. Akun darurat
(break-glass) dijelaskan di [secrets.md](../operations/secrets.md).

## Izin dan peran

**Satu model yang memutuskan.** OpenFGA (bergaya Zanzibar, dengan relasi di basis data PostgreSQL miliknya sendiri)
mengevaluasi `contracts/authz/model.fga`; pengujiannya ada di `contracts/authz/*.fga.yaml`. Hubungan wadah dan isinya
menurunkan pemberian akses: platform memuat gunung api, katalog, aplikasi, target akses, dan sumber daya armada; gunung
api memuat stasiun dan lokasinya; stasiun memuat alirannya; katalog memuat peristiwanya. Katalog hanya mewarisi
kepemilikan, sehingga hak membaca dan memilih fase di sebuah katalog selalu diberikan pada katalog itu sendiri.

| Peran | Dapat |
|---|---|
| `viewer` | membaca metadata dan data |
| `analyst` | `viewer`, ditambah memilih fase di sebuah katalog (pada platform: membuat katalog) |
| `reviewer` | `analyst`, ditambah meninjau, memfinalkan, menolak, dan memulihkan |
| `operator` | mengelola stasiun, lokasi, peralatan, program, peluncuran, dan feed |
| `owner` | segalanya pada sumber daya itu, termasuk memberikan peran padanya |
| `admin` | hanya pada platform: pemilik segalanya |

Relasi yang sempit diberikan dengan sengaja dan tidak pernah tersirat dari `viewer`: `precise_location_reader`, `device`
(agen milik stasiun itu sendiri), `writer` (menambahkan data ke aliran), `measurer`, `locator`, dan `classifier`
(aplikasi pada sebuah katalog, jika pengaturan katalog itu mengaktifkan tugasnya), `signaller` (layanan yang memunculkan dan
menghilangkan alarmnya sendiri), `remote_access_requester`,
`app_user`, `log_reader`, dan `downloader` (rilis). Dalam sebuah katalog, reviewer mengubah peristiwa mana pun dan
analyst hanya peristiwanya sendiri, kecuali jika katalog itu membagikan hak pengubahan (seperti katalog bawaan).
Pembacaan oleh publik adalah pemberian akses kepada `user:*`. Setiap pemberian akses dapat berakhir dengan sendirinya
(`valid_until`).

**Sumber daya memiliki nama lengkap**, `//<service>.openkaldera.org/<collection>/<id>…`, yang didaftar beserta tipe
otorisasinya di `contracts/resources.yaml`; kode pembantu Go (`contracts/go/resname`) dan TypeScript dibangkitkan dari
berkas itu. Id yang sudah ada tetap dipakai; objek dalam model adalah `<type>:<the service's id>` (`station:ST01`,
`catalogue:main`), sehingga pemberian akses tetap berlaku ketika induk nama itu berubah.

**Layanan memeriksa izin bernama**, `<service>.<resource>.<verb>` (`events.events.update`,
`registry.sites.readPreciseLocation`), melalui `platform/internal/authz`. `contracts/authz/permissions.yaml` memetakan
setiap izin ke sebuah relasi pada tipe sumber dayanya dan mendaftar rute yang memerlukannya. Jawaban disimpan sementara
selama 10 detik; ketika OpenFGA tidak dapat dihubungi, pemeriksaan ditolak dan probe kesiapan melaporkannya.

**IAM mengelola pemberian akses sebagai binding**: sebuah peran pada sebuah sumber daya untuk sebuah principal, dengan
batas waktu opsional. Untuk memberikan akses diperlukan `owner` pada sumber daya tersebut. `GET /v1/bindings?resource=`
menyebutkan siapa yang memiliki akses dan mengapa (langsung, melalui grup, atau diwarisi dari wadahnya), `GET /v1/check`
menjawab "Bolehkah X melakukan Y pada Z?", dan `GET /v1/me/permissions` memberi tahu konsol tindakan mana yang
ditampilkan. Keanggotaan grup dan akses aplikasi juga berupa relasi; preset adalah kumpulan binding yang diterapkan
dalam satu permintaan. Layanan menulis relasi struktural dari apa yang dimilikinya (stasiun dalam gunung apinya,
peristiwa dalam katalognya beserta pembuatnya), dan setiap layanan menulisnya ulang dari datanya sendiri saat mulai
berjalan, sehingga penulisan yang gagal pulih dengan sendirinya. Koneksi yang berumur panjang (aliran perubahan
peristiwa) memeriksa akses kembali setiap menit.

**Aplikasi yang boleh dibuka seseorang** adalah pemberian `app_user` pada `app:<id>`, atau pada platform untuk semua
aplikasi. `GET /v1/me` mengembalikan `groups` dan `apps` orang tersebut; menu Layanan di konsol hanya menampilkan
aplikasi itu, dan membuka alamat aplikasi lain menampilkan halaman tanpa akses. Pertukaran token IAM menolak sebuah
aplikasi bagi siapa pun yang tidak memiliki pemberian akses itu. Akses aplikasi adalah kemudahan, tidak pernah menjadi
satu-satunya penghalang: layanan memeriksa setiap permintaan, sehingga aplikasi tanpa izin untuk datanya tidak
menampilkan apa pun. Preset (`GET /v1/presets`, diterapkan dengan `POST /v1/presets/{id}/apply`) mencakup kasus yang
umum: administrator, operator, viewer, analis, analis gunung api, seismolog, staf, dan tiga preset yang lebih sempit.
Tamu mendapat aplikasi ringkasan, kamera, dan bantuan serta stasiun yang dicantumkan; peneliti eksternal mendapat
aplikasi pemilih fase, notebook, dan bantuan, stasiun yang dicantumkan, serta katalog resmi; peserta magang mendapat
aplikasi pemilih fase, jaringan, dan bantuan serta membaca setiap stasiun. Peneliti eksternal atau peserta magang
memilih fase di katalog miliknya sendiri ([seismik](../seismology/seismic.md)).

## Jejak audit

IAM menyimpan satu jejak audit untuk seluruh platform, yang ditampilkan di aplikasi Audit di konsol (`iam.audit.read`).
Tabelnya hanya menerima baris baru: basis data menolak perubahan atau penghapusan baris, dan perubahan yang mengakali
penolakan itu akan terlihat ([Segel](#segel)). IAM menulis perubahannya
sendiri dalam transaksi yang sama dengan perubahan itu; setiap layanan lain menyerahkan perubahannya ke
`POST /v1/audit/entries` dengan token `service:audit-writer`, satu-satunya principal yang diterima rute itu.

- **Yang dicatat.** Setiap `POST`, `PUT`, `PATCH`, dan `DELETE` yang berhasil dengan pemanggil terverifikasi: waktu,
  layanan, orang atau layanan pelakunya, `via`, tindakan, sasaran, dan, jika layanan menjelaskannya, rincian seperti
  versi. Kode server yang mencatatnya, sehingga rute baru tercakup tanpa pekerjaan tambahan.
- **Nama tindakan.** Setiap tindakan berbentuk `sumber_daya.kata_kerja` dalam bahasa Inggris, seperti
  `catalogue.archive` atau `alarm.acknowledge`; IAM menolak bentuk lain, dan catatan tentang perubahan masuk ke
  rinciannya. Namanya berasal dari operationId (`archiveCatalogue` menjadi `catalogue.archive`), atau dari
  `x-audit-action` dalam kontrak jika hasilnya kurang jelas. Konsol menampilkan setiap nama beserta artinya, dan dapat
  menyaring menurut satu tindakan atau seluruh sumber daya (`GET /v1/audit?action=session.*`). Sumber daya atau kata
  kerja baru memerlukan kata-katanya di `console/packages/sdk/src/auditMessages.ts`; sebuah pengujian menyebutkan yang
  belum ada.
- **Proses masuk.** `session.created` memuat metode, alamat klien, dan jumlah percobaan yang gagal sebelumnya.
  `session.failed` memiliki pelaku `anonymous` dan memuat alasannya: `password`, `second_factor`,
  `temporary_password` (yang sudah habis masa berlakunya), `disabled`, atau `expired`. Dalam 15 menit hanya kegagalan pertama untuk sebuah akun dari setiap alamat klien yang dicatat, lalu
  `session.blocked` ketika akun itu mencapai batas. Alamat email tanpa akun dicatat sebagai `unknown account`, tidak
  pernah seperti yang diketik. `session.ended` dicatat ketika seseorang keluar, dan `session.revoked`
  ketika administrator mengakhiri sesinya; sesi yang habis masa berlakunya tidak meninggalkan entri.
- **Yang tidak dicatat.** Pembacaan, permintaan yang ditolak selain proses masuk, uji coba tanpa penyimpanan (dry run), perangkat yang
  mengirim data, panggilan balik dari penyedia pesan, dan pekerjaan yang dilakukan layanan sendiri, seperti tugas
  terjadwal. Dalam kontrak, `x-audit: none` menandai panggilan yang tidak mengubah apa pun yang perlu disimpan
  (pratinjau, tanda sudah dibaca, percakapan asisten), dan `x-audit: people` menandai panggilan yang rutin dilakukan
  layanan (pick, pembacaan alat, sinyal alarm): panggilan orang dicatat, panggilan layanan tidak. Operasi dengan
  `x-step-up` tidak pernah boleh ditandai `none`.
- **Saat IAM tidak dapat dihubungi.** Layanan menyimpan hingga 20.000 entri di memori dan terus mencoba sampai IAM
  menerimanya; setiap entri memiliki id, sehingga tidak ada yang tersimpan dua kali. Entri yang belum terkirim saat
  layanan berhenti ditulis lengkap ke lognya, bertanda `audit=true`. Layanan yang dimatikan paksa kehilangan entri yang
  belum terkirim, tetapi baris log yang ditulisnya untuk setiap perubahan tetap ada.

### Segel

Orang yang dapat mengelola basis data dapat mematikan perlindungannya. Agar hal itu terlihat, IAM memberi nomor urut
tanpa celah pada setiap entri dan menyegelnya bersama segel entri sebelumnya (HMAC-SHA-256). Kuncinya diturunkan dari
kunci MFA milik IAM, yang tidak ada di basis data, sehingga orang yang hanya memegang basis data tidak dapat menyegel
ulang entri yang diubah.

IAM menghitung ulang semua segel saat mulai dan setiap jam, dan memeriksa entri terbaru setiap menit. Hasilnya ada di
aplikasi Audit, dengan tombol **Periksa sekarang**, dan di `GET /v1/audit/integrity`. Pemeriksaan ini menemukan entri
yang diubah, entri yang dihapus, baris yang tidak ditulis IAM, dan entri terbaru yang hilang. Temuan ditulis ke log IAM
sebagai galat, dan layanan kesehatan (`HEALTH_IAM_URL`) menjadikannya insiden, sehingga layanan alarm memberi tahu
petugas piket yang menangani kesehatan platform.

**Jika ada temuan.** Cari tahu siapa yang memiliki akses ke basis data, lalu bandingkan entri-entrinya dengan cadangan
dan dengan log layanan, yang memuat satu baris untuk setiap perubahan. Kemudian, di host yang memiliki pengaturan IAM,
jalankan `iam audit accept "apa yang terjadi"`. Temuan itu tetap ada di jejak audit; pemeriksaan berikutnya
menghitungnya sebagai sudah diterima dan hanya melaporkan yang baru. `iam audit check` memeriksa dari baris perintah dan
keluar dengan kode 1 jika ada yang salah.

**Setelah pemulihan.** Basis data yang dipulihkan dari cadangan berakhir lebih awal daripada yang diingat IAM. Mulai
ulang IAM setelah pemulihan, agar IAM memulai dari jejak yang dipulihkan. Setiap pemeriksaan per jam juga menulis titik
periksa ke log IAM, yaitu nomor dan segel entri terbaru. Bandingkan titik periksa lama dengan `seq` dan `seal` entri itu
untuk menunjukkan bahwa jejaknya masih memuat apa yang dimuatnya saat itu.

**Yang tidak terlihat.** Orang yang memegang basis data sekaligus kunci MFA milik IAM dapat menulis jejak baru yang sah;
hanya titik periksa di log yang akan berbeda. IAM mengingat entri terbaru di memori: entri yang dihapus dalam satu menit
sebelum sempat terlihat, atau selama IAM berhenti, hanya tampak jika dibandingkan dengan titik periksa. Entri yang
tersegel membuktikan apa yang disampaikan kepada IAM, bukan bahwa isinya benar.

`AUDIT_URL` (alamat IAM) dan `AUDIT_TOKEN_FILE` mengaktifkannya. Tanpa keduanya, perubahan hanya ditulis ke log, dan
layanan Go di produksi memberi peringatan saat mulai. Penerbitan tokennya dijelaskan di
[secrets.md](../operations/secrets.md).

## Klasifikasi dan kebijakan data

Dua kontrol berlaku di atas peran:

- **Klasifikasi** pada setiap sumber daya (`public`, `internal`, `restricted`). Koordinat presisi lokasi lapangan, denah
  ruangan, dan lokasi staf bersifat `restricted` dan memerlukan `registry.sites.readPreciseLocation`. API mengembalikan
  geometri yang dikasarkan (misalnya dibulatkan ke 1 km) kepada semua orang lain. API-lah yang menegakkan aturan ini,
  tidak pernah konsol.
- **DataPolicy** pada jaringan, aliran, dan dataset: lisensi (misalnya CC BY 4.0), masa embargo, sitasi dan DOI (FDSN
  menetapkan DOI untuk jaringan), serta pembagian ke luar (FDSNWS, EPOS, WOVOdat). Layanan kueri dan ekspor
  menegakkannya.
