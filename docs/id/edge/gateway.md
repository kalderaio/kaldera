<!-- Translated from ../../edge/gateway.md version d28ab2aeb5d6 -->

# Gateway akuisisi

Gateway (`edge/cmd/gateway`) berjalan di sebuah komputer di kantor observatorium. Gateway membaca server data di
jaringan kantor, yang menjadi sumbernya, dan mengunggah alirannya ke ingest sebagai rekaman miniSEED 3 dengan
pengidentifikasi sumber FDSN. Satu gateway dapat membaca beberapa sumber, dari jenis apa pun yang didukung.

## Protokol yang didukung

| Jenis | Server | Yang diterima | Cara gateway melanjutkan |
|---|---|---|---|
| `scream` | Scream! (TCP 1567) | Blok GCF: data dan status | Gateway mengambil blok langsung pada satu koneksi (`0xf9`) dan mengambil nomor urut 16-bit yang hilang pada koneksi kedua (`0xff`). |
| `seedlink` | SeedLink 3.1, mode multistasiun (sering kali TCP 18000) | Rekaman miniSEED 2.4 berukuran 512 byte: Steim-1, Steim-2, INT16, INT32, atau teks | Satu koneksi membawa semua stasiun dari sumber itu. Setiap stasiun melanjutkan setelah nomor urut terakhir yang disimpannya (`DATA <next>`). |

SeedLink 4 belum didukung. Klien memisahkan handshake dari bagian protokol lainnya, sehingga versi 4 dapat ditambahkan
sebagai handshake dan pembaca paket kedua. Mode satu stasiun (uni-station) juga tidak didukung: gateway selalu mengirim
perintah `STATION`.

Untuk SeedLink, gateway mengubah miniSEED 2.4 menjadi miniSEED 3 (`shared/mseed3`, `DecodeV2`):

- gateway membaca header tetap, blockette 1000 (encoding, urutan byte, panjang rekaman), dan blockette 1001
  (mikrodetik);
- awal rekaman adalah BTIME-nya, ditambah koreksi waktu jika header belum menerapkannya, ditambah mikrodetik dari
  blockette 1001;
- SID dibentuk dari kode SEED;
- cuplikan dikodekan ulang sebagai Steim-2, atau sebagai bilangan bulat 32-bit jika tidak bisa.

Rekaman log tetap menjadi rekaman teks.

## Jalur data

Semua jenis mengikuti jalur yang sama:

1. Sebuah blok atau rekaman didekode dan dicari dalam pemetaan sumbernya.
2. Rekaman yang terpetakan ditulis ke buffer gelombang dengan fsync.
3. Data dari aliran yang belum dipetakan disimpan mentah di buffer aliran tak terpetakan, dengan tanda sumbernya. Aliran
   itu dicantumkan dalam status (`unmapped`) dan di `GET /v1/discovery` sebagai pemetaan yang siap diisi. Ketika
   registri kemudian memetakan aliran itu, data yang disimpan dikirimkan.
4. Baru setelah itu sumber memajukan keadaannya (nomor urut) di `state.json`.
5. Uplink memajukan kursor buffer-nya hanya setelah ingest menjawab 200.

Setelah crash, gateway mungkin meminta data yang sudah dimilikinya. Arsip menghapus duplikatnya. Gateway tidak pernah
melewatkan data.

## Konfigurasi

Berkas gateway hanya berisi hal-hal yang bersifat lokal baginya:

```json
{
  "gateway_id": "gw-office-1",
  "sources": [
    { "id": "scream", "kind": "scream", "addr": "10.0.0.5:1567" },
    { "id": "office-sl", "kind": "seedlink", "addr": "10.0.0.7:18000" }
  ],
  "data_dir": "/var/lib/kaldera-gateway",
  "ingest_url": "https://ingest.example:8443",
  "fleet_url": "https://device.example:8443",
  "status_addr": "127.0.0.1:8092"
}
```

Selebihnya disimpan di registri. Setiap hal sampai ke gateway melalui keadaan yang diinginkan
(`GET /v1/gateways/{id}/desired-state` pada layanan device) dan diterapkan tanpa mulai ulang:

- pemetaan aliran setiap sumber;
- canary;
- probe tautan;
- untuk sumber SeedLink, permintaannya.

Halaman [Pemasangan pertama](../operations/deployment.md#pemasangan-pertama) di konsol menambahkan gateway pertama dan
menulis berkasnya. Setelah itu Anda mengubah pemetaannya di halaman Gateway (tab Pemetaan) atau dengan `PUT /v1/gateways/{id}/sources/{source}`:

```json
{
  "kind": "seedlink",
  "seedlink": { "stations": ["XX_SL01", "XX_SL02"], "select": ["00HH?"], "begin": "2026-12-01T00:00:00Z" },
  "streams": [
    { "network": "XX", "station": "SL01", "location": "00", "channel": "HHZ", "sid": "FDSN:XX_SL01_00_H_H_Z" }
  ]
}
```

- `stations` mendaftar kode `NET_STA` tanpa wildcard. Setiap stasiun menyimpan nomor urutnya sendiri.
- `select` memuat selektor SeedLink yang berlaku untuk setiap stasiun: `[LL]CCC[.T]`, dengan `?` sebagai wildcard dan
  `!` untuk mengecualikan.
- `begin` adalah titik mulai sebuah stasiun saat pertama kali dibaca. Biarkan kosong untuk hanya mengambil data
  langsung. Stasiun yang nomor urutnya sudah tersimpan selalu melanjutkan dari nomor itu.

Permintaan yang berubah membuat gateway terhubung ulang dengan permintaan yang baru.

Sumber yang disebut registri tetapi tidak ada di berkas dilaporkan dalam kondisi `DesiredStateApplied`. Sumber SeedLink
yang tidak memiliki stasiun di registri akan menunggu, dan melaporkan `SeedLinkConnected=false` dengan alasan
`NotConfigured`.

## Celah data

Gateway menghitung setiap paket yang tidak lagi dimiliki server sebagai celah data yang tidak dapat dipulihkan. Gateway
tidak pernah melewatkannya diam-diam. Setiap kasus dihitung dalam `gaps` dan `lost` milik sumbernya serta dalam
penghitung `gaps_detected` dan `blocks_lost`.

- **Scream!** Gateway meminta lagi setiap nomor urut yang hilang, sampai batas `max_backfill`. Blok yang tidak lagi
  dimiliki Scream!, atau yang tidak tiba setelah `resend_attempts` kali percobaan, dianggap hilang.
- **SeedLink, tanpa selektor.** Nomor urut sebuah stasiun menghitung semua paketnya, sehingga lompatan sebesar *n*
  berarti *n − 1* paket yang tidak lagi dimiliki server. Biasanya gateway terputus lebih lama daripada rentang yang
  ditampung ring server.
- **SeedLink, dengan selektor.** Paket yang tidak dipilih juga menimbulkan lompatan, sehingga lompatan tidak dihitung.
  Sebagai gantinya, setelah terhubung ulang, aliran yang datanya tidak bersambung menurut waktu dihitung sebagai satu
  celah data. Jumlah paket yang hilang tidak diketahui.

Nomor urut kembali ke awal pada 2^24 (SeedLink) atau 2^16 (Scream!). Langkah mundur yang besar berarti server dimulai
ulang dan penomorannya dimulai lagi. Hal ini dihitung dalam `sequence_resets`, dan nomor yang baru dipakai.

## Kesehatan

`GET /v1/status`, yang dikirim setiap 10 s ke layanan device, melaporkan kolom-kolom berikut untuk setiap sumber:

- `connected` dan `since`;
- `last_packet`;
- `lag_seconds`: berapa lama setelah akhir datanya paket terakhir tiba;
- `packets`, `gaps`, dan `lost`.

Setiap jenis menambahkan kolomnya sendiri:

- Scream!: nama server, `last_seq`, dan `pending_recovery`;
- SeedLink: salam pembuka server, dan untuk setiap stasiun nomor urutnya, paket terakhirnya, dan apakah server
  menolaknya.

Kondisi `ScreamConnected` dan `SeedLinkConnected` merangkum sumber dari setiap jenis. Jika salah satunya bernilai false,
kondisi itu menyebut server pertama yang mati (`acquisitionServers/<addr>`). Layanan kesehatan menjadikan server itu
akar masalahnya.

## Simulator

- `edge/cmd/screamsim` adalah server Scream!.
- `edge/cmd/slsim` adalah server SeedLink 3.1 yang menerbitkan sinyal sintetis sebagai rekaman Steim-2. Flag-nya:
  - `-backlog`: data yang diterbitkan sebelum koneksi pertama, agar ada data lama yang dapat dijangkau `begin`;
  - `-start-seq`: membuat nomor urut lebih cepat kembali ke awal;
  - `-drop-every`: menutup setiap koneksi pada selang waktu tertentu;
  - `-skip-every` dan `-skip`: menghabiskan nomor urut tanpa paket, yang harus dihitung gateway sebagai hilang.

`make e2e-edge-seedlink` menjalankan gateway, slsim, dan ingest bersama-sama.
