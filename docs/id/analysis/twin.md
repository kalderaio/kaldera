<!-- Translated from ../../analysis/twin.md version ac74ee06f52b -->

# Kembaran digital

Layanan twin (`platform/cmd/twin`, `platform/internal/twin`) memodelkan jaringan pemantauan sebagai satu graf: stasiun,
pos dan kantor, tautan, catu daya, gateway, dan komputer akuisisi. Layanan ini menyimpan kondisi setiap node dari waktu
ke waktu, mengetahui apa yang bergantung pada apa, menghitung apa yang akan ikut padam akibat sebuah kegagalan, dan
memprakirakan kapan kondisi yang memburuk akan melampaui batasnya. Aplikasi Kembaran digital di konsol
(`console/apps/twin`) membacanya. API-nya adalah `contracts/openapi/twin.yaml`.

Kembaran dibangun dari layanan-layanan yang memiliki setiap fakta (registri, perangkat, kesehatan dan kendali mutu,
Planner, peristiwa, deformasi) dan tidak pernah menjadi sumber kebenaran itu sendiri, sehingga dapat dibangun ulang dari
layanan-layanan tersebut. Kembaran tidak menambahkan cara baru untuk mengubah lapangan: pekerjaan dilakukan melalui
keadaan yang diinginkan (desired state) sebuah stasiun, tugas Planner, dan Broadcast.

## Sumber

Kembaran tidak memiliki data lapangan. Setiap `TWIN_POLL_EVERY` (bawaan 30 s), setiap replika membaca sumber-sumbernya
sebagai `service:twin`:

| Sumber | Yang diambil kembaran |
|---|---|
| Registri `/v1/network`, `/v1/changes` | Struktur: lokasi, stasiun, tautan, aset, akuisisi; log perubahan |
| Perangkat `/v1/gateways`, `/v1/stations/status` | Laporan gateway (aliran yang dibawa, probe tautan), status stasiun, konfigurasi yang diinginkan |
| Kendali mutu `/v1/qc/streams`, `/v1/qc/soh` | Tanda aliran, latensi, kondisi kesehatan saat ini dan riwayatnya (untuk prakiraan) |
| Kesehatan `/v1/incidents/history` | Insiden, untuk log perubahan |
| Planner `/v1/maintenance`, `/v1/tasks` | Kunjungan dan status tugas, untuk log perubahan dan untuk menutup prediksi |
| Peristiwa `/v1/events` (dari katalog) | Peristiwa terbaru yang menjadi dasar penilaian dampak (pick P) |

Jika sebuah sumber tidak menjawab, kembaran mempertahankan pembacaan terakhirnya dan mencatat peringatan di log.
Perubahan pada registri atau laporan gateway membangun ulang graf pada pembacaan berikutnya. Peluncuran armada tidak
dibaca, karena rutenya memerlukan operator platform. Perubahan pada build agen yang diinginkan terlihat di status
perangkat, dan kembaran mencatatnya sebagai perubahan firmware `fleet`.

`service:twin` adalah pembaca platform dan pembaca katalog yang dipakainya (`TWIN_CATALOGUE`, bawaan `main`). Principal
ini juga pembaca lokasi tepat pada platform, sehingga cakupan dapat memakai koordinat setiap stasiun. Kembaran
meneruskan koordinat hanya kepada pemanggil yang boleh membacanya. Secara lokal, token dan pemberian aksesnya ada di
`deploy/local/config/tokens.json` dan `deploy/local/config/authz-seed.yaml`.

Di kluster, siapkan satu kali setelah IAM berjalan:

1. Di aplikasi Identitas & akses di konsol, terbitkan token layanan (jenis layanan, subjek `twin`) dan simpan di OpenBao
   pada `platform/twin-service-token` (properti `token`).
2. Di Identitas & akses, berikan kepada `service:twin` tiga peran: pembaca platform, pembaca lokasi tepat pada platform,
   dan pembaca katalog yang dibacanya (`TWIN_CATALOGUE`).

Tanpa peran lokasi tepat, registri menyembunyikan koordinat stasiun yang dibatasi dari kembaran, dan analisis dampak
tidak melaporkan area terlokasi. Pengguna demo yang dibatasi dalam isi awal lokal hanya ada untuk menguji penyaringan
per objek dan tidak disiapkan di kluster.

Riwayat kendali mutu pada demo dimulai saat stack dimulai. Karena itu `scripts/local/demo.sh` menjalankan
`scripts/local/seed-soh-history.py`, yang menulis 14 hari contoh kondisi kesehatan sebelum pembacaan nyata pertama
setiap stasiun (baterai ST04 menurun), sehingga prakiraan dan prediksi dapat dicoba. Skrip ini tidak pernah berjalan di
kluster.

## Kondisi dan ketergantungan

Sebuah sisi dari A ke B berarti A membutuhkan B. Sisi-sisi satu node yang berbagi grup adalah alternatif. Misalnya, dua
gateway yang membawa aliran yang sama adalah alternatif. Sebuah kegagalan memadamkan setiap node yang tidak lagi
memiliki alternatif. Node yang kehilangan satu alternatif tetapi masih memiliki yang lain berstatus menurun. Akar
penyebabnya diambil dari sumber-sumber:

- gateway yang luring (`gateway-offline`)
- tautan yang tidak dijangkau gateway mana pun (`link-down`)
- stasiun yang semua alirannya mati (`no-data`)

Kegagalan kemudian menyebar ke node yang bergantung padanya (`upstream:<node>`). Stasiun juga berstatus menurun akibat
tanda kendali mutu, tanda kondisi kesehatan, GPS yang tidak terkunci, agen yang luring, atau aliran yang berhenti.
Sebuah tautan berstatus menurun ketika kehilangan paketnya mencapai batas gangguan.

## Riwayat

Pemegang Lease (`LEADER_LEASE`) menyimpan riwayat di PostgreSQL:

- `twin_snapshots`: keadaan setiap node, satu kali per hari UTC.
- `twin_state_changes`: setiap perubahan keadaan yang berarti (kondisi, alasan, konfigurasi, atau metrik yang bergeser
  melebihi ambangnya).
- `twin_hours`: kondisi terburuk per node dan jam, dipakai oleh linimasa.
- `twin_changes`: log perubahan gabungan. Isinya perubahan kondisi dari kembaran sendiri, perubahan konfigurasi dan
  firmware dari status perangkat, perubahan registri, insiden kesehatan, serta kunjungan dan aktivitas tugas Planner.
- `twin_samples`: kehilangan paket tautan dan penyimpanan per jam, dipakai oleh prakiraan.

Keadaan pada suatu waktu lampau adalah snapshot hari itu dengan perubahan keadaan sesudahnya yang diterapkan. Waktu
sejak pembacaan terbaru dan seterusnya dijawab secara langsung. Untuk waktu di dalam riwayat yang disimpan tetapi
sebelum catatan pertama kembaran, setiap node berstatus tidak diketahui (`not-recorded`). Riwayat yang lebih tua dari
`TWIN_RETENTION_DAYS` (bawaan 30) dipangkas setiap jam. Masa simpan yang lebih panjang hanya memerlukan nilai yang lebih
besar.

## Dampak

`POST /v1/impact` menggagalkan node yang diberikan pada graf sebagaimana adanya saat ini (atau pada `at`) dan
melaporkan:

- node yang padam atau kehilangan redundansi
- stasiun dan kanal yang hilang
- grid cakupan sebelum dan sesudah
- pengaruhnya pada peristiwa terbaru di katalog

Node yang sudah padam sebelum kegagalan tidak dihitung lagi, tetapi node yang digagalkan selalu ditampilkan sebagai
gagal.

Cakupan adalah ukuran penyaringan berdasarkan geometri stasiun. Sebuah sel terlokasi baik bila memiliki empat stasiun
atau lebih dalam 10 km dan celah azimut paling besar 180°. Sel terlokasi cukup dengan tiga stasiun dan celah paling
besar 270°. Selain itu, sel hanya terdeteksi.

Sebuah peristiwa terdampak bila kehilangan sedikitnya satu stasiun yang pick fase P-nya dipakai peristiwa itu. Peristiwa
tidak dapat lagi ditentukan lokasinya bila jumlah stasiun tersebut turun dari empat atau lebih menjadi kurang dari
empat. Peristiwa tanpa pick dinilai dari stasiun-stasiun yang berada dalam jarak deteksi untuk magnitudonya. Skenario
(`twin_scenarios`) dibagikan kepada semua orang yang boleh melihat daftarnya.

## Prakiraan dan prediksi

Setiap `TWIN_FORECAST_EVERY` (bawaan 15 menit), pemegang Lease mencocokkan garis lurus pada setiap deret nyata:

- tegangan baterai (minimum harian) dan posisi massa (maksimum harian, komponen yang paling jauh dari pusat), dari
  riwayat kondisi kesehatan milik kendali mutu
- kehilangan paket tautan dan penyimpanan, dari cuplikan per jam milik kembaran sendiri

Garis itu diproyeksikan 30 hari ke depan dengan pita 2σ. Batas baterai dan posisi massa berasal dari kendali mutu. Batas
untuk kehilangan paket tautan (5 %, 20 %) dan penyimpanan (80 %, 95 %) adalah milik kembaran sendiri. Dengan riwayat
kurang dari tiga hari, garis dicocokkan pada nilai per jam dan digambar, tetapi tidak memberikan tanggal pelampauan.
Jika tidak demikian, siklus harian akan tampak seperti tren.

Prakiraan menjadi prediksi bila melampaui sebuah batas dalam 45 hari dengan keyakinan 0,25 atau lebih. Keyakinan adalah
r² × panjang riwayat (hari/14, paling besar 1) × sebuah faktor yang turun dari 1 menuju 0,4 makin jauh
waktu pelampauan ke depan. Tanggal batas tindakan adalah tanggal pelampauan
dikurangi waktu persiapan untuk jenis pekerjaan itu: 3 hari untuk baterai, pemusatan ulang massa, dan tautan, 2 hari
untuk penyimpanan. Sebuah prediksi membawa kode tindakan (`replace_battery`, `recentre_mass`, `free_storage`,
`inspect_link`), dan konsol yang menyusun kalimatnya.

Orang dapat mengabaikan sebuah prediksi (alasan wajib diisi) atau memulihkannya. Konsol membuat tugas Planner dengan
izin Planner milik pemanggil sendiri, lalu mencatatnya dengan `POST /v1/predictions/{id}/task`, yang menandai prediksi
itu terencana. Prediksi ditutup ketika tidak lagi diprakirakan, atau ketika tugasnya selesai atau dibatalkan.

Pada demo, kendali mutu menyimpan sekitar satu hari riwayat kondisi kesehatan. Baterai simulasi mengikuti siklus harian,
dan posisi massa konstan. Karena itu demo memberikan prakiraan baterai dan posisi massa per jam tanpa pelampauan dan
tanpa prediksi. Tidak ada gateway yang mem-probe tautan ST04 dan tidak ada host yang melaporkan penyimpanan, sehingga
keduanya tidak memiliki prakiraan.

## Gunung api

Kembaran juga memodelkan setiap gunung api di registri sebagai satu tempat bertemunya beberapa pengukuran. Pengukuran
itu dibaca pada saat permintaan dari layanan-layanan yang memilikinya, sebagai principal kembaran sendiri, dan yang
disimpan hanya run model maju.

- **Keadaan gabungan** (`GET /v1/volcanoes/{id}/state?from&to&step`): dikelompokkan ke dalam bin per jam (bawaan untuk
  rentang sampai 7 hari) atau per hari, paling banyak 366 hari dan 2000 bin. Setiap bagian melaporkan statusnya sendiri
  (`ok`, `forbidden`, `unavailable`, `not_configured`, `later`), sehingga satu sumber yang hilang tidak pernah
  menyembunyikan yang lain.
  - Kegempaan menurut jenis peristiwa dan deret nilai-b berasal dari layanan events.
  - RSAM dan indeks frekuensi berasal dari aliran stasiun-stasiun gunung api itu, melalui fdsnws. Setiap bin berisi
    median dari minimum bucket dan nilai puncaknya.
  - Perpindahan per stasiun berasal dari solusi harian layanan deformasi, dengan laju radial 30 hari ke belakang. Waktu
    pencocokan setiap model sumber ditandai pada sumbu yang sama.
  - Tingkat aktivitas adalah tingkat yang berlaku pada akhir setiap bin.
  - Termal berasal dari layanan termal (`thermal.data.read`): wilayah yang diamati setiap kamera dengan batasnya,
    pembacaan terbaru dalam metrik wilayah itu, pembacaan terpanas, dan jumlah anomali per bin; piksel titik panas
    satelit dan VRP lintasan tertinggi per bin; serta alarm termal yang sedang berlaku.
  - Gas masih berupa penampung sementara (`later`).
- **Pemandangan** (`GET /v1/volcanoes/{id}/scene?at&days`): gunung api sebagaimana keadaannya pada suatu waktu, sampai 5
  tahun ke belakang. Isinya:
  - stasiun dalam kerangka lokal yang berpusat di puncak, dengan kecepatan teramatinya selama 90 hari sebelum `at`;
  - apa yang diprediksi di sana oleh model Mogi pilihan yang berlaku pada `at`, serta posisi dan kedalaman sumber itu;
  - hiposenter dari hari-hari sebelum `at` (paling banyak 3000, yang terbesar lebih dahulu);
  - medan dari ubin SRTM di bawah `TWIN_DEM_DIR`, bila diisi. Tanpanya, konsol menggambar permukaan sebagai profil
    melalui puncak dan ketinggian stasiun, dan menyatakan bahwa gambar itu skematis.
  - Garis kubah, jalur lahar, dan hujan abu dicantumkan sebagai lapisan yang menyusul.
- **Medan** (`GET /v1/volcanoes/{id}/terrain?half_km&cols`): model elevasinya saja, pada grid persegi yang berpusat di
  puncak, untuk hiposenter 3D di konsol.
  - `half_km` adalah setengah sisi persegi (0,5 sampai 30, bawaan 8) dan `cols` adalah jumlah titik sepanjang satu sisi
    (2 sampai 301, bawaan 161). Ketinggian dalam meter di atas permukaan laut, dan null bila ubin tidak memiliki nilai.
  - `terrain` bernilai null bila `TWIN_DEM_DIR` tidak diisi atau tidak memiliki ubin di sana. Gunung api tanpa puncak
    menjawab 422.
- **Model maju** (`POST /v1/volcanoes/{id}/forward`): sumber titik Mogi atau dislokasi persegi Okada (1985) dalam
  setengah ruang elastis (rasio Poisson 0,25). Posisi diukur dari puncak dan kedalaman di bawahnya, seperti pada layanan
  deformasi.
  - Jawabannya memberikan kecepatan prediksi di setiap stasiun deformasi, residu terhadap kecepatan teramati selama
    jendela yang dipilih (bawaan 90 hari), residu ternormalisasi, RMS berbobot, χ² tereduksi, reduksi varians, tilt
    radial di stasiun tilt, dan medan pengangkatan 41 × 41.
  - Prediksi Mogi cocok dengan prediksi layanan deformasi sendiri dalam beberapa perseratus mm/tahun.
- **Run** (`/v1/volcanoes/{id}/runs`): model maju yang disimpan beserta masukan, jendela, dan hasilnya. Nama atau
  catatan sebuah run dapat diubah. Sumber dan jendelanya tidak dapat diubah: simpan run baru sebagai gantinya.

## Siapa boleh melakukan apa

| Izin | Mengizinkan |
|---|---|
| `twin.state.read` | Graf, snapshot, linimasa, perubahan, ringkasan |
| `twin.impact.simulate` | Dampak |
| `twin.scenarios.list` / `twin.scenarios.update` | Membaca / menyimpan, mengubah, dan menghapus skenario |
| `twin.forecasts.read` | Prakiraan dan prediksi |
| `twin.predictions.update` | Mengabaikan, memulihkan, mencatat tugas |
| `twin.volcanoes.read` (pada gunung api) | Daftar gunung api, keadaan gabungan, pemandangan, medan, model maju |
| `twin.forwardRuns.list` (pada gunung api) / `twin.forwardRuns.update` | Membaca / menyimpan, mengganti nama, dan menghapus run |

Izin-izin ini berlaku pada platform, dan memilikinya di sana menampilkan semuanya. Pemanggil yang tidak memilikinya
hanya melihat node yang boleh dibacanya melalui `twin.stations.read`, `twin.sites.read`, `twin.links.read`, dan
`twin.assets.read`. Izin-izin itu memakai relasi yang sama dengan registri. Jika pemanggil tidak boleh membaca satu pun
di antaranya, jawabannya 403. Gateway, metrik probe tautan, insiden kesehatan, dan catatan Planner berlaku untuk seluruh
platform di layanannya masing-masing, sehingga hanya pembaca platform yang melihatnya. Alasan yang menyebut node
tersembunyi diberikan tanpa nama node itu (`upstream`, `redundancy`). Peristiwa terbaru memerlukan
`events.catalogues.get` pada katalog. Setiap perubahan menulis rekaman audit dengan nama lengkap sumber dayanya
(`twin_scenario`, `twin_prediction`).

## Menjalankannya

Secara lokal, `scripts/local/demo.sh up` menjalankan kembaran di :8115. Kembaran membaca sumbernya setiap 15 s dan
menyimpan riwayatnya di basis data `twin`. `scripts/e2e/twin.sh` memeriksa hal-hal berikut terhadap demo yang sedang
berjalan:

- graf
- rekonstruksi keadaan pada waktu tertentu setelah perubahan keadaan yang diinginkan
- dampak kegagalan satu gateway dibandingkan dengan keduanya
- skenario
- prediksi, bila demo menghasilkannya
- orang yang hanya boleh membaca dua stasiun

`scripts/e2e/twin-volcano.sh` (`make e2e-twin-volcano`) memeriksa keadaan gabungan, pemandangan saat ini dan sebelum
model sumber, Mogi terhadap layanan deformasi, Okada, validasi, run, dan siapa yang boleh melihatnya.

Di kluster, `deploy/k8s/base/twin` menjalankan dua replika dengan PodDisruptionBudget, peran Lease, dan kebijakan
jaringan ke sumber-sumbernya dan PostgreSQL. Job PreSync `twin-migrate` menerapkan skemanya. Rahasia `twin-database` dan
`twin-service-token` berasal dari OpenBao.

| Pengaturan | Bawaan |
|---|---|
| `TWIN_ADDR` | `:8115` |
| `TWIN_DATABASE_URL` | Wajib di produksi; tanpanya, riwayat disimpan di memori |
| `TWIN_MIGRATE` | `auto`, atau `check` (di kluster) |
| `TWIN_REGISTRY_URL`, `TWIN_DEVICE_URL`, `TWIN_QC_URL`, `TWIN_HEALTH_URL`, `TWIN_PLANNER_URL`, `TWIN_EVENTS_URL` | Sumber-sumbernya; registri wajib di produksi |
| `TWIN_CATALOGUE` | `main` |
| `TWIN_DEFORMATION_URL`, `TWIN_FDSNWS_URL` | Solusi dan model deformasi; aliran RSAM dan spektral |
| `TWIN_THERMAL_URL` | Kamera termal, wilayah yang diamati, titik panas, dan alarm |
| `TWIN_DEM_DIR` | Ubin SRTM `.hgt` untuk medan pada pemandangan dan hiposenter 3D; bila tidak diisi, permukaan digambar skematis di pemandangan dan tidak digambar di 3D |
| `TWIN_SERVICE_TOKEN_FILE` atau `TWIN_TOKEN` | Token milik kembaran sendiri |
| `TWIN_POLL_EVERY` | `30s` |
| `TWIN_FORECAST_EVERY` | `15m` |
| `TWIN_RETENTION_DAYS` | `30` |
| `LEADER_LEASE`, `POD_NAME`, `POD_NAMESPACE` | Lease yang memilih replika yang mencatat |
