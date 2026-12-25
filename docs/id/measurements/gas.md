<!-- Translated from ../../measurements/gas.md version c2357b61aba7 -->

# Geokimia gas

Layanan gas (`platform/cmd/gas`, port 8120) dan aplikasi Gas di konsol (`console/apps/gas`). Keduanya mencakup empat
hal: fluks SO2 dari DOAS pemindai dan traverse bergerak, rasio MultiGAS di bibir kawah, kampanye pengambilan sampel
fumarol beserta rantai penyimpanan sampel dan hasil laboratoriumnya, dan tren gas di samping kegempaan, RSAM, dan tilt.
Gas juga menjadi salah satu sumber papan alarm. API-nya adalah `contracts/openapi/gas.yaml`.

## Apa yang disimpan

- **Instrumen:** stasiun DOAS pemindai (dengan geometri pindai: arah bidang, sudut kerucut, sudut pertama dan terakhir,
  langkah), DOAS bergerak, dan MultiGAS, masing-masing ditempatkan menurut posisinya di sebuah gunung api.
- **Pindaian:** satu untuk setiap sapuan DOAS. Sebuah pindaian memiliki profil kolom (sudut, kolom miring dalam ppm·m)
  atau, bila diimpor, hanya fluksnya. Ketinggian, kecepatan, dan arah kepulan disertakan, bersama asal kecepatannya.
- **Traverse:** posisi dan kolom sepanjang perjalanan di bawah kepulan.
- **Pembacaan MultiGAS:** CO2/SO2, H2S/SO2, dan H2O/SO2 dalam satu jendela, dengan puncak SO2, kecocokan setiap rasio,
  dan tanda.
- **Fumarol, kampanye, dan sampel:** sampel diambil di sebuah fumarol selama sebuah kampanye. Yang dicatat adalah suhu
  dan metodenya, rantai penyimpanan (diambil, dikirim, diterima, dianalisis, dibuang, catatan), dan hasil laboratorium
  dalam mol%.
- **Ambang:** satu set untuk setiap gunung api. Nilai bawaan berlaku sampai seseorang menyimpan ambang gunung api itu
  sendiri.

## Fluks

Untuk pindaian yang memiliki profil:
1. Latar adalah median dari seperlima kolom yang terendah.
2. Setiap kolom di atasnya menjadi kolom vertikal `VC = SC·cos(a)` pada `x = H·tan(a)` melintasi kepulan.
3. Fluksnya adalah `∫VC dx × v⊥`, dengan `v⊥` kecepatan kepulan melintasi bidang pindai. SO2 adalah 2,62 × 10⁻⁶ kg/m²
   per ppm·m, dan t/d = kg/s × 86,4.

Ketidakpastiannya menggabungkan galat sumber kecepatan, galat ketinggian kepulan sebesar 15 %, dan galat kolom.

Penilaian otomatis bergantung pada tiga hal: seberapa lengkap kepulan berada di dalam pindaian, kolom puncak, dan sudut
perpotongan kepulan dengan bidang pindai. Seorang peninjau dapat mengganti penilaian itu. Pindaian yang dikirim ulang
tetap memiliki tinjauannya.

Fluks sebuah traverse adalah jumlah dari kolom setiap langkah dikalikan jarak bertandanya melintasi arah kepulan,
dikalikan kecepatan kepulan.

Deret harian adalah rata-rata pindaian baik dan sedang pada setiap hari UTC, dengan traverse ditampilkan di sampingnya.

## MultiGAS

Penilaian berasal dari tanda:
- `low_so2` bila puncak SO2 di bawah 1 ppm;
- `low_fit` bila r² di bawah 0,6;
- tanda apa pun yang dipasang di stasiun.

Pembacaan buruk tetap tersimpan dalam catatan, tetapi tidak dipakai dalam tren rasio dan alarm.

## Alarm

Setiap `GAS_EVALUATE_EVERY` (bawaan 30 s), layanan mengevaluasi setiap gunung api:
- **Fluks SO2:** median fluks dari pindaian yang dinilai baik atau sedang dalam jendela fluks. Diperlukan sedikitnya
  `min_good_scans`. Status waspada muncul pada `flux_watch_t_d` dan peringatan pada `flux_warning_t_d`.
- **CO2/SO2:** median rasio dalam jendela rasio terhadap median hari-hari baseline sebelumnya. Status waspada muncul
  saat rasio mencapai `co2_so2_jump` kali baseline, dan peringatan mulai dari `co2_so2_warning` bila nilai itu
  diisi. H2S/SO2 hanya memunculkan status waspada, dengan cara yang sama, bila `h2s_so2_jump` diisi.

`GET /v1/alarms` mengembalikan kondisi saat ini dan riwayatnya: kapan masing-masing mulai dan berakhir, serta puncaknya.
Layanan alarm membacanya secara berkala (`ALARMS_GAS_URL`) dan memunculkan satu alarm untuk setiap kondisi pada gunung
api itu: waspada sebagai sedang, peringatan sebagai tinggi. Ketika kondisinya berakhir, alarm di sana selesai.

## Tren

`GET /v1/trends` menempatkan hal-hal berikut pada satu sumbu harian:
- fluks;
- rasio;
- jumlah gempa menurut jenis (layanan events);
- RSAM stasiun pertama yang memantau gunung api itu (fdsnws);
- tilt (layanan deformasi).

Layanan membaca sumber luar sebagai principal-nya sendiri, `service:gas`. Sumber yang tidak dikonfigurasi atau tidak
menjawab dilaporkan demikian; tren lainnya tetap dikembalikan.

Penanda menunjukkan perubahan tingkat aktivitas, alarm gas, dan kampanye.

## Data masuk

- **Dikirim:** sebuah layanan penulis mengirim pindaian ke `POST /v1/scans` dan pembacaan MultiGAS ke
  `POST /v1/multigas`, paling banyak 1000 sekaligus. Ini memerlukan izin `gas.readings.write` (relasi `writer`, tidak
  dapat didelegasikan kepada orang).
- **Impor:** `POST /v1/import` menerima tiga jenis CSV, yang dipisahkan koma, titik koma, atau tab:
  - `flux`: hasil fluks gaya NOVAC;
  - `multigas`: pembacaan;
  - `results`: hasil laboratorium, dicocokkan dengan sampel melalui kode.

  Dengan `dry_run`, yang dikembalikan adalah pratinjau dan galat di setiap baris. Berkas dengan galat pada baris mana
  pun ditolak seluruhnya. Konsol juga membaca CSV traverse (lon, lat, kolom) dan mengirimkannya ke `POST /v1/traverses`.
- **Contoh:** khusus untuk demo, `gas seed` menulis contoh instrumen, pindaian, pembacaan, traverse, fumarol, dan
  kampanye untuk gunung api pertama di registri, semuanya ditandai `origin: sample`. `GAS_SIMULATE=true` terus
  menghasilkan contoh pindaian dan pembacaan setiap menit. Pengaturan ini ditolak di produksi.

## Siapa boleh melakukan apa

Izin berada pada platform (bagian `gas.*` di `contracts/authz/permissions.yaml`):
- pembaca membaca semuanya;
- analis meninjau kualitas pindaian dan pembacaan;
- kontributor mengimpor data serta mengelola kampanye dan sampel;
- peninjau mengubah instrumen, fumarol, dan ambang.

Hasil hanya dapat dimasukkan setelah laboratorium menerima sampelnya. Mengubahnya memerlukan catatan koreksi. Sampel
yang sudah dianalisis tidak dapat dihapus.

## Menjalankannya

- **Secara lokal:** `scripts/local/demo.sh up` melakukan hal berikut:
  - membuat basis data;
  - menerbitkan token `service:gas`;
  - menjalankan `gas seed`;
  - menjalankan layanan di :8120 dengan data simulasi;
  - mengarahkan layanan alarm ke layanan ini.
- **Pengujian:** `go test ./internal/gas/` berjalan pada penyimpanan di memori. Isi `TEST_POSTGRES_URL` dan
  `TEST_OPENFGA_URL` untuk menjalankannya pada Postgres dan OpenFGA.
- **Ujung ke ujung:** `make e2e-gas` berjalan terhadap demo dengan proses masuk yang sebenarnya. Cakupannya: izin,
  sebuah instrumen dan ambang, pindaian yang memunculkan alarm gas di papan alarm, tinjauan, impor, dan rantai
  penyimpanan sebuah sampel sampai hasilnya. Setelah datanya dihapus, pengujian ini memeriksa bahwa alarm di papan
  selesai.
- **Di kluster:** `deploy/k8s/base/gas`. Sebuah Job migrasi berjalan lebih dahulu, lalu dua replika berjalan dengan
  `GAS_MIGRATE=check`. Rahasianya adalah `gas-database` dan `gas-service-token`; tokennya disimpan di OpenBao pada
  `platform/gas-service-token`. Berikan kepada `service:gas` peran pembaca dan penulis pada platform dan peran pembaca
  pada katalog.
