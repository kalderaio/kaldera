<!-- Translated from ../../duty/broadcast.md version a7c3318a66c4 -->

# Broadcast

Broadcast menyimpan kontak yang diperingatkan dan diberi informasi oleh platform (instansi, desa, sekolah, redaksi
berita, dan orang-orang di dalamnya), templat pesan yang sudah ditinjau, kanal keluarnya pesan (WhatsApp, email, SMS,
Telegram), dan siaran: siapa yang menerimanya, persetujuan, pengiriman, penyampaian, balasan, dan konfirmasinya.
Aplikasi konsolnya adalah `console/apps/broadcast`. Layanannya adalah `platform/cmd/broadcast` dengan kode di
`platform/internal/broadcast`, dan kontraknya `contracts/openapi/broadcast.yaml`.

## Yang disimpan

| Hal | Penjelasan |
|---|---|
| Kontak | Seseorang dengan nomor telepon, alamat email, WhatsApp dan Telegram, organisasi, wilayah, bahasa, grup statis, dan kesediaan per kanal (bersedia atau menolak, kapan, dan bagaimana). Aktivitasnya adalah setiap perubahan, keputusan kesediaan, pesan, dan balasan. |
| Organisasi | Instansi, kantor desa, sekolah, redaksi berita… Menghapus organisasi tidak menghapus kontaknya. |
| Grup | Daftar yang diisi secara manual, atau segmen yang anggotanya mengikuti aturan (wilayah, jenis organisasi, organisasi, bahasa, daftar, memiliki alamat pada suatu kanal). |
| Blokir | Alamat yang tidak pernah dikirimi pada suatu kanal (pentalan permanen, keluhan, nomor tidak sah). |
| Templat | Susunan kata yang sudah ditinjau per bahasa dan kanal, dengan `{{variables}}`, berversi. Teks WhatsApp setiap bahasa memiliki persetujuan WhatsApp sendiri. |
| Kanal | Pengaturannya, rahasia yang hanya dapat ditulis, kuota harian, laju, biaya, dan aturan kesediaan, serta penyedia yang mengirimkannya. |
| Kebijakan pengiriman | Jam tenang, prioritas mana yang memerlukan persetujuan, zona waktu, masa simpan, kata kunci berhenti dan konfirmasi. |
| Siaran | Pesan kepada audiens di beberapa kanal, dengan prioritas, rincian CAP untuk peringatan dan keadaan darurat, jadwal, cadangan SMS, dan permintaan konfirmasi. Setelah dikirim: penerimanya, siapa yang dilewati dan mengapa, serta riwayat penyampaiannya. |
| Balasan | Pesan balik dari kontak: konfirmasi, pertanyaan, STOP, atau lainnya. |

Kontak dideduplikasi berdasarkan permintaan (email atau telepon yang sama, atau nama yang hampir sama di organisasi
yang sama) lalu digabung: kontak utama menyimpan setiap alamat, grup, dan catatan dari yang lain beserta riwayatnya,
dan pada setiap kanal keputusan kesediaan yang terbaru yang berlaku. Impor CSV memetakan kolom di browser dan mengirim
baris; setiap baris diperiksa seperti kontak baru, duplikat (telepon atau email yang sama) dilewati, diperbarui, atau
dibuat lagi, dan baris yang salah dilaporkan.

## Aturan

- **Siapa yang menerima siaran.** Anggota grup dan segmennya, orang-orang di organisasinya, dan kontak yang disebut
  satu per satu, dikurangi pengecualian. Pada setiap kanal, sebuah kontak dilewati jika tidak memiliki alamat yang sah
  di sana, ada dalam daftar blokir, menolak, atau kanal itu mewajibkan kesediaan (WhatsApp selalu mewajibkannya) yang
  belum tercatat. Penolakan berlaku untuk setiap prioritas, termasuk keadaan darurat.
- **Aturan dua orang.** Penyunting terakhir sebuah templat tidak dapat menyetujuinya; pengaju sebuah siaran tidak
  dapat menyetujuinya (403). Prioritas dalam `approval_priorities` pada kebijakan (secara bawaan imbauan, peringatan,
  dan keadaan darurat) harus disetujui sebelum dikirim.
- **Pemeriksaan pengiriman** (ditolak dengan 422 yang menyebutkan masing-masing): kanal dipilih dan terhubung; ada
  pesan dalam setiap bahasa yang dipakai di setiap kanal; WhatsApp hanya dari templat siaran itu, yang disetujui
  WhatsApp dan tidak diubah; setiap variabel terisi; peristiwa CAP, wilayah, dan waktu kedaluwarsa di masa depan untuk
  peringatan dan keadaan darurat; jadwal tidak di masa lalu; sedikitnya satu penerima yang dapat dijangkau; jika
  dikirim sekarang, sisa kuota harian setiap kanal mencukupi pesannya (SMS menghitung segmen).
- **Jam tenang.** Pesan rutin dan imbauan yang jatuh tempo pada jam tenang menunggu sampai jam tenang berakhir
  (`held_until`); pesan yang masih dalam antrean ketika jam tenang mulai juga menunggu. Peringatan dan keadaan darurat
  dikirim kapan saja.
- **STOP.** Balasan yang merupakan kata kunci berhenti langsung mencatat kontak itu menolak kanal tersebut
  (`keyword_stop`), dan pesan untuknya yang masih dalam antrean di kanal itu dibatalkan. START atau MULAI mencatatnya
  bersedia lagi (`keyword_start`).
- **Konfirmasi.** Dengan `request_ack`, balasan yang memuat kata kunci konfirmasi menandai penerimanya sudah
  mengonfirmasi dan tiba dalam keadaan sudah ditangani.
- **CAP dan laporan.** Peringatan CAP 1.2 dari sebuah siaran peringatan dan laporan per penerima sebuah siaran (CSV)
  dibuat di konsol dari siaran itu dan penerimanya.

## Pengiriman

`POST /v1/broadcasts/{id}/send` mengambil snapshot: satu penerima per kontak dan kanal, yang dilewati beserta
alasannya, nilai-nilai kontak (nama, organisasi, peran, wilayah), dan, dengan `fallback_sms`, tujuan SMS jika pesan
WhatsApp atau Telegram gagal. Daftar penerima itulah antreannya.

Pengirim antrean (di setiap replika, satu putaran setiap `BROADCAST_DISPATCH_EVERY`, dan langsung setelah pengiriman
atau percobaan ulang):
1. mengklaim pesan yang jatuh tempo dalam satu transaksi, di bawah advisory lock PostgreSQL milik layanan, sehingga
   dua replika tidak pernah mengklaim pesan yang sama. Pesan yang siarannya dibatalkan, atau yang
   kontaknya sejak itu menolak, berakhir dibatalkan. Sebuah pesan menunggu jika jam tenang menahannya, kuota harian kanal habis (sampai hari
   berikutnya menurut Asia/Jakarta), atau laju kanal sudah terlampaui (setiap pesan memajukan laju sebesar 60 s ÷
   `rate_per_minute`);
2. mengirimkannya di luar transaksi, beberapa sekaligus;
3. mencatat setiap hasil: terkirim (dengan id pesan dari penyedia) atau gagal dengan alasan, sementara (dapat dicoba
   ulang) atau permanen. Kegagalan WhatsApp atau Telegram memasukkan SMS cadangan ke antrean.

Klaim gugur setelah dua menit: jika sebuah replika mati di tengah pengiriman, replika lain mengirim apa yang
diklaimnya. Sebuah pesan dengan demikian mungkin terkirim dua kali; tidak ada yang hilang. Tanda terima (sampai,
dibaca, gagal) dan balasan datang belakangan dari penyedia. Penyedia tanpa tanda terima (relai SMTP, Telegram)
menganggap pesan yang diterimanya sudah sampai; pesan terkirim tanpa tanda terima selama satu hari dianggap tuntas.
Sebuah siaran berstatus `sending` sampai setiap penerimanya tuntas, lalu `sent`, `failed` (semua pesan gagal), atau
`cancelled`. Percobaan ulang mengirim lagi kegagalan yang bersifat sementara, sebagai upaya baru.

## Penyedia

`BROADCAST_PROVIDERS` menyebutkan penyedia setiap kanal; kanal yang tidak disebutkan **disimulasikan**. Kolom
`provider` pada kanal menunjukkan yang mana, dan konsol menandai kanal yang disimulasikan.

| Kanal | Penyedia | Status | Yang diperlukan |
|---|---|---|---|
| semua | `simulated` | Bawaan, dipakai demo | Tidak ada. Tidak ada pesan yang keluar. Penyampaian, kegagalan dengan alasan yang nyata, pembacaan, konfirmasi, pertanyaan, dan sesekali STOP dimainkan dari kunci setiap pesan, sehingga pemuatan ulang menunjukkan cerita yang sama. Tinjauan templat WhatsApp memerlukan dua puluh detik; kata-kata promosi ditolak. |
| email | `smtp` | Nyata | Konfigurasi kanal `smtp_host`, `smtp_port`, `smtp_username`, `from_address` (serta `from_name`, `reply_to`), rahasia `smtp_password`. STARTTLS pada setiap port selain 465 (TLS implisit); relai tanpa TLS hanya dengan `BROADCAST_SMTP_PLAIN=true`, yang ditolak di produksi. Diterima oleh relai dianggap sudah sampai; pentalan kembali ke alamat pengirim. |
| whatsapp | `whatsapp_cloud` | Nyata | Akun WhatsApp Business di Cloud API: konfigurasi `phone_number_id`, `business_account_id`, rahasia `access_token` (token pengguna sistem dengan `whatsapp_business_messaging` dan `whatsapp_business_management`). Pesan dikirim sebagai templat yang disetujui `kal_<template id>_<language>` dengan parameter bernama; **Ajukan ke WhatsApp** membuat templat itu, dan layanan menanyakan keputusannya setiap beberapa detik. `BROADCAST_WHATSAPP_API` mengganti versi Graph API. |
| sms | `sms_http` | Nyata | Gateway bergaya Twilio: `BROADCAST_SMS_URL` (endpoint pesannya, misalnya `https://api.twilio.com/2010-04-01/Accounts/<sid>/Messages.json`), `BROADCAST_SMS_ACCOUNT` (pengguna basic-auth; tanpa ini, kuncinya dipakai sebagai bearer token), konfigurasi `sender_id`, rahasia `api_key`. Dengan `BROADCAST_PUBLIC_URL`, setiap pesan meminta callback status. |
| telegram | `telegram_bot` | Nyata | Bot dari @BotFather: konfigurasi `bot_username`, rahasia `bot_token`. Bot hanya dapat menulis kepada seseorang setelah orang itu memulainya, melalui id obrolan numeriknya (@username menjangkau kanal dan grup publik). Diterima dianggap sudah sampai; Telegram tidak melaporkan pembacaan. |

Misalnya `BROADCAST_PROVIDERS=email=smtp,whatsapp=whatsapp_cloud,sms=sms_http,telegram=telegram_bot`. Aktifkan kanal
dengan urutan ini: masukkan kredensialnya ke penyimpanan rahasia, sebutkan penyedianya, tetapkan konfigurasi dan
rujukan rahasianya di **Kanal**, kirim pesan uji, dan (untuk tanda terima dan balasan) daftarkan callback-nya.

## Kredensial

Rahasia kanal tidak pernah dikembalikan, dicatat di log, atau disimpan sebagai teks biasa. Rahasia yang ditulis di
konsol disegel dengan AES-256-GCM memakai kunci di `BROADCAST_SECRETS_KEY_FILE` (32 byte, heksadesimal atau base64),
terikat pada kanal dan namanya. Sebagai ganti nilai, sebuah rahasia dapat berupa rujukan ke tempat penyimpanan rahasia
menaruhnya:
- `ref:file:NAME`: berkas di `BROADCAST_SECRETS_DIR` (bawaan `/var/run/secrets/broadcast`), karena external secret
  `broadcast-providers` memasang setiap properti `platform/broadcast-providers` di OpenBao (`whatsapp-access-token`,
  `email-smtp-password`, `sms-api-key`, `telegram-bot-token`, …);
- `ref:env:BROADCAST_NAME`: variabel lingkungan yang namanya diawali `BROADCAST_` (dipakai oleh isi awal demo).

Rujukan dibaca pada saat pengiriman, sehingga merotasi kredensial di OpenBao tidak memerlukan perubahan di sini. Tanpa
kunci, hanya rujukan yang diterima. Merotasi kunci penyegel membuat rahasia yang disegel tidak dapat dibaca (pesan
kanal itu gagal dengan `provider_auth`): tulis ulang rahasianya, atau pakai rujukan.

## Callback

Penyedia melaporkan tanda terima dan balasan ke `/v1/webhooks/{provider}` melalui proksi konsol
(`https://<console>/api/broadcast/v1/webhooks/…`; isi `BROADCAST_PUBLIC_URL` dengan
`https://<console>/api/broadcast`). Callback tidak membawa token; masing-masing diverifikasi dengan tanda tangan atau
rahasia penyedia itu sendiri, dan nonaktif sampai hal itu diatur:

| Endpoint | Diverifikasi dengan | Penyiapan |
|---|---|---|
| `POST /v1/webhooks/simulated` | `X-Signature-256: sha256=<hex HMAC-SHA256 of the body>` dengan `BROADCAST_WEBHOOK_SECRET_FILE` | Pengujian dan demo: sebuah balasan (`{"type":"reply","channel","from","text"}`) atau status (`{"type":"status","ref","status","reason"}`). |
| `GET`, `POST /v1/webhooks/whatsapp` | Handshake langganan dengan `BROADCAST_WHATSAPP_VERIFY_TOKEN_FILE`; `X-Hub-Signature-256` dengan app secret Meta di `BROADCAST_WHATSAPP_APP_SECRET_FILE` | Di aplikasi Meta: Webhooks, URL callback dan verify token, lalu langganan akun WhatsApp ke `messages`. |
| `POST /v1/webhooks/sms` | `X-Twilio-Signature` (HMAC-SHA1 dari `BROADCAST_PUBLIC_URL` + path dan formulir yang diurutkan) dengan `api_key` kanal SMS | Callback status diminta per pesan; atur URL pesan masuk nomor itu ke endpoint yang sama. |
| `POST /v1/webhooks/telegram` | `X-Telegram-Bot-Api-Secret-Token` sama dengan `BROADCAST_TELEGRAM_WEBHOOK_SECRET_FILE` | `https://api.telegram.org/bot<token>/setWebhook?url=<endpoint>&secret_token=<secret>` |

Email tidak memiliki callback: pentalan tiba di alamat pengirim; tambahkan pentalan permanen ke daftar blokir.

## Siapa boleh melakukan apa

Izin berada pada platform (bagian `broadcast.*` di `contracts/authz/permissions.yaml`): kontak, siaran, balasan, dan
kanal adalah untuk operator (kontak adalah data pribadi); analis dan operator membaca templat; operator menulis
templat dan siaran serta mengirimkannya; peninjau menyetujui; hanya pemilik yang mengonfigurasi kanal dan kebijakan
pengiriman. Menyetujui, mengirim, dan mengonfigurasi tidak dapat didelegasikan ke aplikasi eksternal. Pemanggilnya
selalu orang yang disebut oleh token.

## Menjalankannya

| Pengaturan | Arti |
|---|---|
| `BROADCAST_ADDR` | Alamat dengar, bawaan `:8114`. |
| `BROADCAST_DATABASE_URL` | PostgreSQL; wajib di produksi (tanpa ini, semuanya ada di memori). |
| `BROADCAST_MIGRATE` | `auto` menerapkan migrasi saat mulai; `check` (produksi) menolak berjalan sampai Job `broadcast-migrate` menerapkannya. |
| `BROADCAST_PROVIDERS`, `BROADCAST_SMTP_PLAIN`, `BROADCAST_WHATSAPP_API`, `BROADCAST_SMS_URL`, `BROADCAST_SMS_ACCOUNT`, `BROADCAST_TELEGRAM_API` | Penyedia, di atas. `BROADCAST_TELEGRAM_API` mengganti alamat API Telegram, untuk pengujian. |
| `BROADCAST_SECRETS_KEY_FILE`, `BROADCAST_SECRETS_DIR` | Kredensial, di atas. |
| `BROADCAST_PUBLIC_URL`, `BROADCAST_WEBHOOK_SECRET_FILE`, `BROADCAST_WHATSAPP_APP_SECRET_FILE`, `BROADCAST_WHATSAPP_VERIFY_TOKEN_FILE`, `BROADCAST_TELEGRAM_WEBHOOK_SECRET_FILE` | Callback, di atas. Berkas yang tidak dipasang oleh penyimpanan rahasia membuat endpoint-nya nonaktif. |
| `BROADCAST_DISPATCH_EVERY` | Seberapa sering pengirim antrean mencari pesan yang jatuh tempo, bawaan `500ms`. |

`broadcast migrate up|status|check` menjalankan migrasi; `broadcast seed` menulis kontak fiktif demo (alamat
example.org, nomor +62 812-0000-xxxx), grup, templat, kanal pada penyedia simulasi, dan satu siaran dalam setiap
status, dengan mempertahankan yang sudah ada. `/readyz` melaporkan PostgreSQL dan OpenFGA. Perubahan dicatat dalam log
audit dengan orang dan nama sumber dayanya; nilai rahasia tidak pernah dicatat. Catatan pengiriman dan balasan yang
lebih lama dari `retention_days` pada kebijakan dihapus setiap jam; siaran tetap menyimpan jumlahnya.

Di Kubernetes (`deploy/k8s/base/broadcast`): dua replika, Job migrasi, kebijakan jaringan yang hanya mengizinkannya
menjangkau PostgreSQL, IAM, dan OpenFGA, serta SMTP/HTTPS di luar kluster untuk para penyedia (NetworkPolicy tidak
dapat menyebut nama host: persempit dengan CNI atau proksi egress), dan external secret `broadcast-database`,
`broadcast-secrets-key`, serta `broadcast-providers`.

Secara lokal, `scripts/local/demo.sh` membuat kunci dan rahasia callback simulasi di `.state/demo`, mengisi data awal,
dan memulai layanan dengan semua kanal disimulasikan. `make e2e-broadcast` menjalankan `scripts/e2e/broadcast.sh`
terhadapnya: proses masuk, izin, kontak, impor, aturan dua orang, pengiriman dan penuntasan, callback STOP, jam
tenang, dan rahasia yang hanya dapat ditulis. Pengujian Go (`go test ./internal/broadcast/`, dengan
`TEST_POSTGRES_URL` untuk PostgreSQL) mencakup setiap endpoint dan aturan, pengirim antrean, para penyedia terhadap
server tiruan, dan tanda tangan callback.
