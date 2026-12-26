<!-- Translated from ../../duty/alarms.md version 98144461a5c3 -->

# Alarm & piket

Alarm & piket mengumpulkan kondisi yang dilaporkan layanan-layanan platform ke dalam satu daftar alarm. Aplikasi ini
meneruskan setiap alarm ke tim yang bertugas, memanggil petugas piket melalui Broadcast, dan melakukan eskalasi sampai
ada yang mengakuinya. Aplikasi ini juga menyimpan jadwal piket. Aplikasi konsolnya adalah `console/apps/alarms`.
Layanannya adalah `platform/cmd/alarms` dengan kode di `platform/internal/alarms`, dan kontraknya
`contracts/openapi/alarms.yaml`.

Setiap sumber memegang ambangnya sendiri. Layanan ini tidak pernah memutuskan bahwa ada yang salah: layanan ini
mengambil apa yang dilaporkan setiap layanan pemilik, lalu menambahkan penerusan, pemanggilan, eskalasi, dan catatan.

## Sumber

| Sumber | Cara masuknya | Muncul ketika | Prioritas |
|---|---|---|---|
| Pemicu peristiwa (peringatan aktivitas dari pemilih fase dan detektor) | Topik Kafka `alert.activity.v1` milik layanan peristiwa, dibaca sebagai grup `alarms`; `GET /v1/alerts?state=firing` juga ditanyai secara berkala, sehingga pesan yang terlewat atau lama tetap dicocokkan | sebuah peringatan menyala atau diperbarui; alarm hilang ketika peringatan itu selesai | critical → critical, warning → high, info → low |
| Kesehatan platform, termasuk ketertinggalan consumer Kafka | `GET /v1/health` pada layanan kesehatan, ditanyai secara berkala; insiden yang terbuka beserta akar penyebabnya | sebuah insiden terbuka; alarm hilang ketika insiden ditutup | high untuk layanan, lapisan layanan data, gateway, dan server akuisisi; low untuk satu aliran; selain itu medium |
| Lahar | `GET /v1/alarms` pada layanan lahar, ditanyai secara berkala | sebuah sungai berada pada status watch, warning, atau flow | watch → medium, warning → high, flow → critical |
| Notis penerbangan | `GET /v1/volcanoes` pada layanan penerbangan, ditanyai secara berkala | penerbitan ulang notis sebuah gunung api sudah lewat tempo | high |
| Gas | `GET /v1/alarms` pada layanan gas, ditanyai secara berkala | fluks SO2 atau rasio gas sebuah gunung api berada di atas ambang yang dipegang layanan gas | watch → medium, warning → high |
| Gempa berulang | `GET /v1/alarms` pada layanan similarity, ditanyai secara berkala | laju sebuah keluarga gempa berulang melonjak | medium |
| Lokasi sumber dari amplitudo | `GET /v1/alarms` pada layanan ASL, ditanyai secara berkala | perpindahan tereduksi sebuah gunung api bertahan di atas ambangnya | high |
| Termal | `GET /v1/alarms` pada layanan termal, ditanyai secara berkala | sebuah wilayah yang diamati melewati ambangnya atau anomali, atau ada titik panas satelit baru | watch → medium, warning → high |
| Infrasonik | `GET /v1/alarms` pada layanan infrasonik, ditanyai secara berkala | sebuah letusan dari lubang letusan melewati tingkat tekanan tereduksi | watch → medium, warning → high |
| Kriteria multiparameter | dievaluasi di sini, dengan data yang dibaca dari layanan pemiliknya | syarat-syarat sebuah kriteria terpenuhi bersamaan | sesuai yang diatur dalam kriteria |
| Kembaran jaringan | `GET /v1/predictions` pada layanan twin, ditanyai secara berkala | sebuah prediksi terbuka | critical → medium, selain itu low |
| Manual | `POST /v1/alarms` | seseorang memunculkannya | sesuai pilihan |
| Sinyal layanan | `POST /v1/signals` dengan token layanan | sebuah layanan memunculkan atau menghilangkan kondisi yang memiliki kunci; dengan cara ini detektor menyarankan [pengaturan swarm](../seismology/seismic.md#aplikasi-otomatis) | sesuai yang dikirim; low untuk detektor |

Pembacaan berkala yang gagal tidak mengubah apa pun: alarm dari sumber itu tetap seperti semula, dan kegagalannya
tampil di Pengaturan → Sumber. Mengakui alarm di sini tidak mengakuinya di layanan sumber.

## Alarm

Sebuah alarm memiliki prioritas (P1 kritis sampai P4 rendah), sumber, tempat atau bagian yang menjadi pokoknya, kunci
deduplikasi, lini masa, dan tangga eskalasi. Alarm bergerak melalui status berikut:
- **muncul** ketika sumber pertama kali melaporkan kondisinya;
- **ditanggapi** ketika seseorang mengakuinya dan menanganinya. Ini menghentikan tangga eskalasi;
- **selesai** dengan sebuah catatan. Jika kondisinya masih dilaporkan, alarm tetap selesai dan tidak aktif sampai
  kondisi itu hilang lalu muncul kembali;
- **hilang** ketika sumber berhenti melaporkan kondisinya sebelum ada yang menyelesaikannya.

Kondisi yang sama, jika dilaporkan lagi, memperbarui alarm yang masih terbuka. Jika kondisi itu kembali dalam sepuluh
menit setelah hilang, alarm yang sama dibuka lagi, kedipnya dihitung, dan tidak ada yang dipanggil lagi. Alarm yang
ditunda keluar dari papan aktif dan tidak dieskalasi sampai waktunya habis. Penundaan memerlukan alasan dan berlaku 5
menit sampai 7 hari.

## Penerusan, jadwal piket, dan eskalasi

Aturan dicoba secara berurutan. Aturan aktif pertama yang cocok dengan sumber, jenis tempat atau bagian, id, dan
prioritas terendah menentukan timnya, serta apakah alarm memanggil orang atau hanya ditampilkan di papan. Alarm yang
tidak cocok dengan aturan mana pun ditampilkan sebagai tidak diteruskan.

Setiap tim memiliki anggota menurut urutan rotasi, seorang kepala piket, panjang giliran jaga, dan waktu mulai.
Petugas piket adalah anggota yang sedang mendapat giliran, kecuali jika sebuah penggantian menugaskan orang lain untuk
sementara. Tukar giliran menukar dua giliran jaga antara dua orang. Petugas cadangan adalah orang berikutnya dalam
rotasi. Catatan serah terima dapat ditulis untuk setiap giliran jaga, selama atau sesudah giliran itu.

Tangga eskalasi tim memiliki paling banyak enam tingkat, masing-masing dengan waktu tunggu dan sasaran (utama,
cadangan, atau kepala piket). Tingkat 1 biasanya langsung. Setiap tingkat dipanggil ketika waktu tunggunya sejak alarm
muncul sudah lewat, selama belum ada yang mengakui. Panggilan dikirim melalui `POST /v1/pages` milik Broadcast: pesan
pendek di kanal-kanal tim, dikirim langsung ke kontak yang emailnya cocok, tanpa persetujuan dan tanpa jam tenang.
Panggilan itu menyebutkan di mana alarm dapat diakui.

## Latihan

Latihan mengirim alarm uji lewat jalur alarm sungguhan, untuk mengetahui apakah sebuah alarm akan sampai ke seseorang.
Peninjau (reviewer) memulainya di halaman Latihan (`alarms.drills.run`), atau mengatur jadwalnya di sana: setiap
beberapa minggu, pada hari dan jam tertentu menurut sebuah zona waktu. Orang yang memulainya memilih sumber yang
ditirukan, prioritasnya, dan berapa lama waktu untuk menanggapi.

Petugas piket menerima pesan sungguhan di kanal-kanal tim, dengan judul yang diawali `[DRILL]`, dan tangga eskalasi naik
seperti biasa. Mereka menanggapinya seperti alarm lain. Halaman itu menampilkan setiap langkah saat terjadi, beserta
waktunya sejak latihan dimulai:

| Langkah | Lulus ketika |
|---|---|
| Sumber | sumber itu terdengar dalam sepuluh menit terakhir; jika tidak, muncul peringatan yang tidak menggagalkan latihan |
| Aturan alarm | sebuah aturan meneruskan alarm seperti itu ke sebuah tim dan memanggil tim itu |
| Petugas piket | jadwal piket menyebut seseorang |
| Pesan | Broadcast sudah mengirimnya; jika penyedia memastikan pesan itu sampai, halaman menyebutkannya |
| Ditanggapi | seseorang menanggapi alarm uji dalam batas waktu (15 menit jika tidak diubah) |

Latihan yang gagal memunculkan alarm sungguhan (sumber `drill`, prioritas high), karena alarm sungguhan pun akan gagal
dengan cara yang sama. Alarm itu hilang ketika latihan yang sama, dengan sumber dan prioritas yang sama, berikutnya
lulus. Orang yang memulai latihan atau mengatur jadwalnya juga mendapat pesan di kotak masuk. Teruskan alarm dari sumber
`drill` ke tim selain tim yang diuji, agar jadwal piket yang rusak tidak menyembunyikan peringatan tentang dirinya
sendiri.

Latihan tidak dimulai selama latihan lain berjalan atau selama ada alarm kritis yang terbuka. Latihan terjadwal menunggu
paling lama 12 jam, lalu dilewati, dan halaman itu menyebutkannya. 200 latihan terakhir disimpan. Latihan tidak dihitung
di papan, di analitik, atau dalam apa yang dibaca layanan lain.

**Yang tidak diuji latihan.** Latihan dimulai di titik laporan sumber diterima. Apakah pemilih fase, alat gas, atau
kamera akan menangkap sesuatu tidak diuji; yang ditampilkan hanya kapan sumber itu terakhir terdengar.

## Kotak masuk

Setiap orang memiliki kotak masuk di konsol pada `/inbox`, yang dibuka dari lonceng atau pencarian. Isinya, dari yang
terbaru:
- setiap alarm dalam 90 hari terakhir, terbuka maupun sudah berakhir, jika orang itu boleh membaca alarm
  (`alarms.alarms.read`). Alarm dicatat baik ada yang sedang masuk maupun tidak, sehingga kejadian semalam tersedia di
  pagi hari;
- 500 pesan terakhir yang ditampilkan aplikasi-aplikasi konsol kepada orang itu, misalnya "Pengaturan disimpan", juga
  selama 90 hari.

Alarm dibaca dari daftar alarm, bukan disalin, sehingga setiap butir menunjukkan bagaimana kondisinya berakhir. Pesan
aplikasi ada di `alarms_inbox_messages`, dan apa yang sudah dibaca setiap orang ada di `alarms_inbox_state`. Kotak
masuk hanya milik pemiliknya: API menentukan orangnya dari token. Sampai seseorang menandai sebuah butir untuk pertama
kali, butir yang lebih lama dari satu hari dianggap sudah dibaca.

Lonceng menampilkan apa yang perlu diperhatikan sekarang, dari layanan-layanan pemiliknya, dan menyimpan status
bacanya di browser. Membaca atau menutup sebuah butir di sana juga menandainya sudah dibaca di kotak masuk, dan
menandainya di kotak masuk memperbarui lonceng di browser yang sama. "Tandai semua dibaca" di lonceng hanya mencakup
apa yang ditampilkan lonceng. Status stasiun (luring, antrean unggah) hanya muncul di lonceng; kotak masuk memuatnya
ketika layanan kesehatan memunculkan alarm untuk status itu. Jika layanan ini mati, lonceng tetap berfungsi, dan pesan
aplikasi yang ditampilkan selama itu tidak disimpan.

## Analitik

Alarm per jam dibandingkan dengan patokan umum enam alarm per jam, jam dengan lebih dari sepuluh alarm (banjir), alarm
yang muncul tiga kali atau lebih (berkedip), alarm yang terbuka lebih dari sehari (bertahan), waktu rata-rata sampai
diakui, dan bagian alarm yang diakui dalam sepuluh menit.

## Menjalankannya

| Variabel | Arti |
|---|---|
| `ALARMS_ADDR` | alamat dengar, bawaan `:8119` |
| `ALARMS_DATABASE_URL` | Postgres; jika kosong, semuanya disimpan di memori |
| `ALARMS_TICK` | seberapa sering penundaan yang habis waktunya diakhiri, serta tangga eskalasi dan latihan diperiksa, bawaan 15 s |
| `ALARMS_POLL_EVERY` | seberapa sering sumber ditanyai, bawaan 30 s |
| `ALARMS_FLAP_WINDOW` | seberapa cepat kondisi yang kembali dihitung sebagai kedip, bawaan 10 min |
| `ALARMS_HEALTH_URL`, `ALARMS_LAHAR_URL`, `ALARMS_AVIATION_URL`, `ALARMS_TWIN_URL`, `ALARMS_GAS_URL`, `ALARMS_SIMILARITY_URL`, `ALARMS_ASL_URL`, `ALARMS_THERMAL_URL`, `ALARMS_INFRASOUND_URL`, `ALARMS_EVENTS_URL` | layanan sumber; yang kosong tidak ditanyai |
| `ALARMS_FDSNWS_URL`, `ALARMS_REGISTRY_URL`, `ALARMS_DEFORMATION_URL`, `ALARMS_FORECAST_URL` | masukan lain untuk kriteria multiparameter: amplitudo, stasiun, tilt, dan dv/v |
| `ALARMS_CRITERIA_SEED` | kriteria yang ditulis bila basis data belum memilikinya |
| `ALARMS_MIGRATE` | `auto` (bawaan) atau `check` |
| `KAFKA_BROKERS`, `ALARMS_KAFKA_GROUP` | aliran peringatan aktivitas |
| `ALARMS_BROADCAST_URL` | Broadcast, untuk panggilan dan untuk mengetahui apakah pesan latihan sampai |
| `ALARMS_SERVICE_TOKEN_FILE` | token milik layanan ini sendiri untuk sumber dan Broadcast |
| `ALARMS_CONSOLE_URL` | alamat konsol, untuk tautan di dalam panggilan |

`alarms seed` membaca pengguna IAM sebagai JSON dari masukan standar, lalu menambahkan dua tim contoh dan lima aturan
jika belum ada tim. Demo melakukan ini, membuat kontak Broadcast untuk setiap pengguna, dan menjalankan layanan dengan
tick 5 s dan pembacaan sumber setiap 15 s. `make e2e-alarms` menjalankan pengujian ujung ke ujung terhadap demo.
