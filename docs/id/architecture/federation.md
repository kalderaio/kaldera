<!-- Translated from ../../architecture/federation.md version 1b510330c012 -->

# Wilayah, observatorium, dan federasi

Satu instalasi melayani satu observatorium dan gunung api yang dipantaunya. Banyak observatorium menjalankan banyak
wilayah, yang saling berfederasi.

## Wilayah, zona, dan sel

| Istilah cloud | Istilah kaldera | Arti | Contoh |
|---|---|---|---|
| Region | **Wilayah** (sebuah sel) | Instalasi platform lengkap milik satu observatorium: kluster, basis data, arsip, dan ingest-nya sendiri. Dapat diisolasi sepenuhnya dari jaringan luar (air-gapped). | `id-obs1` (observatorium Volcano 1 di Main City) |
| Availability zone | **Zona** | Domain kegagalan di dalam sebuah wilayah: rak, jalur listrik, dan switch yang terpisah. | `id-obs1-a` |
| Edge location, Outposts | **Lokasi edge** | Stasiun atau repeater yang menjalankan agen edge dengan penyimpanan dan kebijakan lokal. | Platform `stn01` |
| Layanan global | **Bidang global** | Federasi identitas, katalog referensi, penemuan lintas wilayah. Opsional. | `global` |

Sebuah wilayah biasanya melayani satu observatorium dan semua gunung api yang dipantaunya. Badan nasional dengan banyak
observatorium menjalankan banyak wilayah di bawah satu organisasi, dan wilayah-wilayah itu berfederasi. Pintu depan (front
door; direncanakan, belum dibangun) menjadi bagian dari wilayahnya. Letaknya di luar gedung kantor, di domain kegagalan
kedua wilayah tersebut.

## Yang melintas antarwilayah

Wilayah nasional (`deploy/k8s/overlays/national`) menarik data dari setiap wilayah observatorium melalui protokol terbuka,
sehingga mitra yang menjalankan SeisComP atau Earthworm juga dapat ikut serta. Setiap sumber daya memiliki satu wilayah
asal, satu-satunya yang menerima penulisan untuknya; wilayah lain menyimpan salinan hanya-baca, sehingga tidak ada konflik
penulisan yang perlu digabungkan.

| Apa | Caranya |
|---|---|
| Bentuk gelombang waktu nyata | `federate` (satu instance per wilayah) membaca SeedLink 4 wilayah itu melalui TLS (listener 18500) untuk pola `NET_STA` dan pemilih aliran (`FEDERATE_STATIONS`, `FEDERATE_SELECT`), lalu mengirimkan rekamannya ke ingest nasional sebagai producer `federation-<region>`. Nomor urut terakhir per stasiun baru disimpan setelah ingest menerima batch-nya, sehingga setelah dijalankan ulang prosesnya berlanjut tanpa celah, dan rekaman yang terkirim dua kali hanya disimpan sekali. Tanpa CA TLS, layanan ini menolak berjalan di produksi. |
| Perubahan registri | Log perubahan berfungsi sebagai outbox: satu replika registry (advisory lock PostgreSQL) menyalin setiap entri ke `resource.events.registry` sebagai CloudEvent (tipe `id.kaldera.registry.<object>.<kind>`, ekstensi `kalderaregion` dan `kalderasequence`) yang memuat objek dalam keadaan setelah perubahan, sehingga salinan tidak perlu memanggil balik melalui WAN. Penyalinan dilanjutkan setelah peristiwa terbaru di topik, dan topik yang riwayatnya bukan miliknya ditolak. Kafka MirrorMaker 2 (`deploy/strimzi/overlays/national`) membawa topik-topik itu sebagai `<region>.resource.events.registry`. Registry nasional menyimpan salinan hanya-baca per wilayah dan menerapkan peristiwa hanya jika nomor urutnya lebih baru, sehingga pemutaran ulang dan duplikat tidak berpengaruh. `GET /v1/regions` menampilkan kemajuan setiap wilayah, sehingga gangguan WAN terlihat sebagai data yang tertinggal; `GET /v1/regions/{region}/objects` menyajikan salinannya. |
| Inventaris stasiun | `federate inventory` membaca `GET /v1/inventory` setiap wilayah setiap 10 menit ke registry nasional, satu dokumen per wilayah. Ingest dan fdsnws nasional memakai inventaris gabungan, yang mencatat wilayah asal setiap stasiun. Wilayah yang tidak dapat dijangkau mempertahankan salinan terakhirnya. Stasiun yang dimiliki wilayah ini tidak pernah digantikan, dan kode yang diklaim dua wilayah tetap menjadi milik pemilik pertamanya. Data mitra tanpa kaldera diambil dari layanan stasiun FDSN mana pun (`"format": "stationxml"` di berkas remotes) melalui pengimpor StationXML, yang juga tersedia sebagai `inventory import-stationxml`. |
| Data yang tidak disimpan secara nasional | Dataselect nasional meneruskan permintaan untuk aliran yang datanya sama sekali tidak dimilikinya ke wilayah asal aliran itu (miniSEED 3, rekaman persis seperti yang disimpan). Wilayah yang tidak dapat dijangkau dilewati dan disebutkan di header `X-Kaldera-Unreachable-Region`, sehingga jawaban sebagian tidak pernah disangka jawaban lengkap. |
| Salinan arsip | CronJob `archive-replicate` (`wavearchive replicate`) menyalin arsip setiap wilayah melalui dataselect setiap jam, jam demi jam hingga dua jam sebelum saat ini (agar pengisian susulan dari gateway sudah masuk). Rekaman mempertahankan byte persisnya dan hanya disimpan sekali, sehingga jendela yang disalin dua kali tidak mengubah apa pun. Kursor per aliran, yang disimpan di bucket arsip, membuat setiap proses hanya mengambil jam-jam yang baru. |
| Status gateway | Gateway mengirimkan statusnya ke layanan device di wilayahnya; health dan konsol membacanya di sana, sehingga tidak ada yang mengakses langsung ke dalam LAN observatorium. |

Saat sebuah tautan putus, kedua sisi tetap bekerja; setelah tersambung kembali, SeedLink melanjutkan dari nomor urutnya dan
MirrorMaker dari offset yang sudah di-commit.

## Otonomi edge dan sel

Yang dilakukan setiap bagian saat koneksinya terputus:

| Terputus dari | Tetap dilakukan | Berhenti dilakukan |
|---|---|---|
| Stasiun kehilangan uplink-nya | Mencuplik, menyangga data (beberapa hari sampai minggu), menerapkan kebijakan degradasinya, menjalankan detektor lokal, merekam klip peristiwa | Pengiriman. Pengisian susulan dilanjutkan secara berurutan saat tautan pulih. |
| Wilayah kehilangan bidang global | Semuanya: ingest, penyimpanan, analisis, penilaian, pemberitahuan, login lokal (identitas dari cache) | Pencarian dan federasi lintas wilayah |
| Wilayah kehilangan gedung kantor | Pintu depan, setelah dibangun, tetap menerima data; sampai saat itu stasiun menyangga data. Pemberitahuan dapat diterbitkan dari layanan keputusan minimal di pintu depan, jika dipasang. | Analisis di kluster kantor |

Aturan yang memungkinkan semua ini:

- Keadaan yang diinginkan sampai di edge sebagai dokumen berversi dan bertanda tangan. Agen menerapkan dokumen sah yang
  terakhir dan tidak pernah menunggu cloud untuk bertindak.
- Token diverifikasi secara lokal dengan kunci publik Ed25519 milik IAM. Layanan memperbarui kunci dan daftar pencabutan
  IAM setiap 30 detik dan mempertahankan salinan terakhir selama IAM tidak dapat dijangkau.
- Setiap pembacaan lintas layanan di bidang data memakai cache dengan batas keusangan yang dinyatakan.
