<!-- Translated from ../../seismology/validation.md version 03f630bb00b3 -->

# Memeriksa perhitungan ilmiah terhadap ObsPy

Perhitungan seismik di layanan dan di konsol diperiksa terhadap ObsPy 1.5 dan SciPy, pada data sintetis yang jawabannya
diketahui bilamana ada. Pemeriksaan ini berjalan bersama pengujian unit, sehingga perubahan yang menggeser suatu hasil
menggagalkan build.

Artinya, aritmetikanya sesuai dengan perangkat lunak acuan. Pemeriksaan ini tidak mengalibrasi apa pun: konstanta ML,
rumus Md, model kecepatan, atau ambang alarm tetap harus ditentukan observatorium untuk gunung apinya sendiri.

## Apa yang dibandingkan

| Perhitungan | Di mana | Acuan | Kesesuaian yang disyaratkan |
|---|---|---|---|
| Filter Butterworth | `platform/internal/dsp` | SciPy `sosfilt` | 1e-9 dari puncak |
| PPSD | `platform/internal/ppsd` | ObsPy `PPSD` | 1 dB (median) |
| STA/LTA rekursif | `services/detector` | ObsPy `recursive_sta_lta` | lihat `test_detector.py` |
| STA/LTA, notch, pencuplikan ulang di konsol | `wavecharts/src/dsp` | detektor, SciPy | lihat `signal.test.ts` |
| Penghilangan respons (kecepatan, perpindahan, percepatan) | `wavecharts/src/dsp` | ObsPy `remove_response` | 0,5 % dari puncak |
| Jejak Wood-Anderson | `wavecharts/src/dsp` | perpindahan ObsPy dan `paz_to_freq_resp` | 0,5 % dari puncak |
| Amax untuk ML | `services/magnitude` | ObsPy `remove_response`; gerakan tanah yang diketahui | 0,1 %; 3 % |
| RSAM | `services/rsam` | ObsPy `slide` dan `detrend` | persis, dalam cacah |
| SSAM, indeks frekuensi, DSAR | `services/spectral` | filter lolos pita ObsPy, 8 corner, fase nol | 5 % (pita mulai 1 Hz); 0,03 untuk indeks |
| Waktu P pertama dan sudut tinggal | `wavecharts/src/dsp/takeoff.ts` | ObsPy TauP, model berlapis, 0,5 sampai 90 km | 0,5 %, 0,3° |
| Rotasi ke N-E dan R-T | `wavecharts/src/dsp/rotate.ts` | ObsPy `rotate2zne`, `rotate_ne_rt` | 1e-9 |
| Gerak partikel | `wavecharts/src/dsp/polarization.ts` | ObsPy `flinn` | 0,2° |
| Spektrum Welch | `wavecharts/src/dsp/spectrum.ts` | SciPy `welch` | 0,1 % |
| Bidang nodal dan bidang bantu, sumbu P, T, dan N | `services/momenttensor`, `focal.ts` | ObsPy `mt2plane`, `aux_plane`, `mt2axes` | 0,05° sampai 0,1° |
| Back-azimuth dan kecepatan semu larik | `services/infrasound` | ObsPy `array_processing` | 1°, 1,5 % |
| Jarak dan azimut | penentu lokasi, infrasonik, konsol | ObsPy `gps2dist_azimuth` (WGS84) | 0,7 %, 0,5° |

Pengujian layanan adalah `tests/test_obspy.py` di setiap layanan. Nilai acuan konsol dibuat secara luring oleh
`response_ref.py`, `signal_ref.py`, dan `tools_ref.py` di `console/packages/wavecharts/src/testdata`; jalankan lagi
hanya jika sebuah metode berubah.

## Kesalahan yang ditemukan

- **Celah terbaca sebagai gerakan tanah.** Layanan magnitudo mengisi celah dengan nol. Pada digitizer yang memiliki
  offset, itu menjadi lonjakan, dan setengah detik yang hilang di dalam sebuah peristiwa terbaca sebagai ML 1,9, padahal
  seharusnya 0,9. Aliran yang memiliki celah di dalam peristiwa kini tidak disertakan dalam ML, dan aliran yang memiliki
  celah antara jendela derau dan akhir koda tidak disertakan dalam Md. Celah di tempat lain disambung dengan garis
  lurus. Ukuran pengklasifikasi dan korelasi relokasi menyambung celah dengan cara yang sama, dan inversi tensor momen
  tidak menyertakan stasiun yang memiliki celah di jendelanya.
- **Celah ikut ditumpuk sebagai derau.** Korelasi harian untuk dv/v hanya menyimpan tanda setiap cuplikan, sehingga
  celah berubah menjadi derau berukuran penuh. Celah kini dibiarkan kosong, dan jendela yang cuplikannya kurang dari 90
  % tidak ditumpuk.
- **Redaman Wood-Anderson.** Konsol memasangkan perbesaran 2080 dengan redaman 0,8. Uhrhammer dan Collins (1990)
  mengukur dan menganjurkan 2080 dengan 0,7; redaman 0,8 adalah pasangan nilai lama 2800. ML terlalu rendah sampai 0,06
  di sekitar 1 Hz, dan kurang dari 0,01 di atas 5 Hz. `estimate_wood_anderson_amplitude` milik ObsPy sendiri masih
  memakai 0,8, sehingga berbeda sebesar itu.

Hasil yang disimpan sebelum perbaikan ini tetap memakai nilai lamanya. Untuk periode yang memiliki celah, ukur kembali
peristiwanya dengan `--replay START END` milik layanan magnitudo, dan hitung ulang dv/v dari halaman perubahan
kecepatan.

## Perbedaan yang diketahui

- **Bumi datar dan bulat.** Jarak dihitung pada bola atau bidang datar lokal, bukan elipsoid WGS84. Perbedaannya sampai
  0,7 % dalam radius 30 km, jauh di bawah ketidakpastian model kecepatan gunung api.
- **Pita spektral** memiliki tepi yang tajam dalam domain frekuensi, sehingga amplitudo sebuah pita berbeda beberapa
  persen dari hasil filter Butterworth, dan lebih besar lagi jika filternya lebih landai.
- **Rektilinearitas** memakai rumus Jurkevics (1988), 1 - (λ2 + λ3) / 2λ1. `flinn` di ObsPy memakai 1 - √(λ2 / λ1),
  sehingga kedua angka itu tidak dapat saling dipertukarkan.
- **ML dari layanan** adalah log10(Amax dalam µm) ditambah konstanta per gunung api. Bawaannya tanpa suku jarak, yang cocok
  untuk jaringan yang dekat dengan lubang letusannya; `ml_distance` menambahkannya. ML Wood-Anderson dari analis di
  aplikasi Peristiwa seismik selalu memiliki suku jarak.

## Pemutaran ulang erupsi nyata

`scripts/replay` menjalankan kode detektor, penentu lokasi, magnitudo, dan RSAM pada 25 jam erupsi tahun 2009 Gunung
Redoubt, Alaska, lalu membandingkan hasilnya dengan katalog yang diterbitkan Alaska Volcano Observatory (USGS Data
Series 531). Jendela itu memuat 1130 peristiwa terbitan pada 10 stasiun, sebuah swarm dangkal, dan letusan pertama.
Skrip dan sumber datanya dijelaskan di `scripts/replay/README.md`. Ini tidak berjalan bersama pengujian unit; jalankan
setelah mengubah layanan-layanan tersebut.

Pengaturan bawaan, kecuali model kecepatan, yang diambil dari katalog terbitan itu sendiri, dan `split_ratio` detektor
sebesar 5 (bawaannya mati):

| Apa | Hasil |
|---|---|
| Lokasi, pick analis, model berlapis | 1129 dari 1130 berhasil ditentukan lokasinya; median selisih episenter 0,4 km; median selisih kedalaman -0,2 km, sebaran 1,4 km |
| Lokasi, pick analis, ruang-setengah bawaan | median selisih episenter 0,7 km; kedalaman lebih dangkal 2,1 km |
| Lokasi, pick dari detektor sendiri | 929 peristiwa; median selisih episenter 2,6 km |
| Deteksi | 982 dari 1130 peristiwa memiliki deteksinya sendiri (sekitar 202 akan terjadi secara kebetulan), 81 berada di dalam deteksi yang lebih panjang, 67 tidak terdeteksi; seluruhnya ada 2200 deteksi |
| Waktu pemicuan terhadap P dari analis, jika selisihnya dalam 1 s | median terlambat 0,03 sampai 0,07 s di delapan stasiun, 0,37 s di RSO |
| ML | seluruh 1129 peristiwa; median selisih 0,12, sebaran 0,24, kemiringan 0,73, korelasi 0,70 |
| ML dengan `ml_distance` (a 1,11, b 0,00189) | seluruh 1129 peristiwa; median selisih 0,87, sebaran 0,17, kemiringan 0,76, korelasi 0,81 |
| Md, rumus bawaan yang belum dikalibrasi | median selisih 0,77, sebaran 0,75, korelasi 0,23 |
| RSAM pada letusan pertama (06:38 UTC) | lebih dari tiga kali tingkat sebelumnya pada menit yang sama di 6 dari 10 stasiun, semenit kemudian di stasiun ketujuh |

RED dan RDJH naik kurang dari tiga kali pada 06:38 dan baru melampauinya 24 menit kemudian, pada sinyal yang lebih kuat
pukul 07:02. RSO sudah terpotong oleh swarm dan tidak pernah mencapainya.

Median selisih ML dihitung pada konstanta bawaan 1,4. Angka itu hanya menunjukkan konstanta yang dibutuhkan jaringan ini:
sekitar 1,3 tanpa suku jarak dan 0,5 dengan suku jarak.

### Masalah yang ditemukan dan sudah diperbaiki

- **Laju cuplik yang bergeser menggagalkan magnitudo.** Digitizer lama melaporkan laju seperti 99,9995 Hz yang sedikit
  berubah antar-rekaman. ObsPy menolak menggabungkan rekaman seperti itu, sehingga 16 peristiwa tidak mendapat
  magnitudo. Kode pengklasifikasi, relokasi, tensor momen, dv/v, dan pemilih fase pembelajaran mesin menggabungkan
  dengan cara yang sama; layanan kemiripan, infrasonik, dan spektral membuang rekaman yang lajunya berbeda; dan detektor
  memulai kanal itu dari awal. Semuanya kini menganggap laju dalam selisih 0,05 % sebagai laju yang sama
  (`kaldera.steady`, `kaldera.same_rate`).
- **Swarm yang rapat terhitung sebagai peristiwa yang lebih sedikit dan lebih panjang.** Detektor menggabungkan
  peristiwa yang berjarak kurang dari 15 s, yang cocok untuk guguran. Kini nilai itu menjadi pengaturan `merge_s`.
- **Peristiwa tertutup oleh peristiwa sebelumnya.** Kanal yang sudah terpicu mengabaikan semuanya sampai sinyalnya
  mereda, sehingga peristiwa kecil menutupi peristiwa lebih besar yang datang sepuluh detik kemudian. Jika `split_ratio`
  diatur, lonjakan yang tiba-tiba memulai peristiwanya sendiri. Sebelumnya, 590 peristiwa memiliki deteksinya sendiri
  pada `merge_s` 2 s; pick dari detektor menghasilkan lokasi untuk 540 peristiwa, kini 929 dengan ketelitian yang sama.
- **Peristiwa swarm digabungkan kembali di katalog.** Saat dikirim, deteksi digabungkan ke peristiwa otomatis mana pun yang
  bertumpang tindih, termasuk peristiwa terakhir dari detektor itu sendiri. Peristiwa yang diawali lonjakan kini hanya
  digabungkan ke peristiwa dengan awal yang sama.
- **Satu kode kanal per gunung api.** Jaringan ini mencampur `EHZ` dan `BHZ`. Pengaturan detektor, RSAM, dan spektral
  kini menerima daftar menurut urutan prioritas, dan memakai satu kanal per stasiun.
- **Amplitudo terpotong ikut dihitung dalam ML.** Aliran yang cacahnya terpotong rata di dalam peristiwa kini tidak
  disertakan dalam ML; Md tetap memakainya.
- **RSAM tidak menunjukkan menit yang terpotong.** Kendali mutu hanya mengenal skala penuh digitizer 24 bit, sehingga kanal
  12 bit yang terpotong pada 2048 cacah tampak baik. Kini puncak yang terpotong rata dikenali pada tingkat berapa pun, dan
  grafik RSAM menandai menit-menit itu: di sini 448 dari 1500 menit RSO, 26 menit DFR, dan 3 menit NCT.

### Yang belum terselesaikan

- Telemetri analog yang jenuh secara halus (REF, RDN) tidak memiliki puncak rata dan tidak dikenali sebagai terpotong,
  baik dalam ML maupun RSAM.
- `split_ratio` memotong sinyal yang menguat dengan cepat: guguran dan tremor sintetis sepanjang 70 s menjadi beberapa
  peristiwa. Uji yang lebih ketat, yang membiarkan guguran tetap utuh, menghilangkan sebagian besar manfaatnya. Karena itu
  fungsi ini berupa pengaturan, yang bawaannya mati.
- Lebih dari setengah deteksi tidak cocok dengan peristiwa terbitan mana pun. Banyak di antaranya jelas terlihat sebagai
  peristiwa kecil yang tidak diterbitkan analis, tetapi bagian yang keliru tidak diketahui. Jika waktu antarstasiun
  digeser, terbentuk sekitar 530 kelompok secara kebetulan, yang merupakan batas atas; sebelumnya sekitar 1560.
- Kemiringan ML tetap di bawah 1 dengan suku jarak. Penyebabnya bukan amplitudo kami: di keempat stasiun amplitudo itu
  sesuai dengan amplitudo dari analis (kemiringan 1,00 sampai 1,06), dan amplitudo analis dalam rumus Hutton dan Boore pun
  menghasilkan kemiringan 0,66. ML terbitan juga bergantung pada periode gelombang dan meluruh lebih cepat terhadap jarak,
  sekitar 1,6 sampai 1,9 kali log10(R). Pita yang lebih sempit serta membuang aliran yang berderau atau terpotong tidak
  mengubahnya.

### Mengenali awal sebuah swarm

[Pemberitahuan swarm](seismic.md#aplikasi-otomatis) dari detektor menghitung onset mendadak yang tercatat bersama oleh
stasiun-stasiun. Pada data ini hitungannya 50 sampai 101 per jam selama 16 jam swarm, 33 pada jam sesudahnya, lalu 0
sampai 12. Pemberitahuan muncul pada 20 dan hilang pada 10. Guguran sintetis menghasilkan 0,02 sampai 0,32 onset per
kejadian dan tremor 1 sampai 2 Hz 0,73. Ambang ini ditetapkan dari satu swarm ini saja.

### Cara lain untuk memisahkan swarm

Dicoba pada data yang sama, sebagai bagian peristiwa terbitan yang ditemukan dalam 1,5 s di luar faktor kebetulan:

| Metode | Ditemukan |
|---|---|
| Detektor sebelumnya, `merge_s` 2 s | 44 % |
| PhaseNet (bobot `instance`), probabilitas P 0,5, pengaturan pemilih fase pembelajaran mesin | 25 % |
| PhaseNet, probabilitas P 0,2 | 49 % |
| Pencocokan templat, 24 peristiwa besar dari 12 jam pertama | 52 % |
| Detektor dengan `split_ratio` 5 | 84 % |

PhaseNet dijalankan pada enam stasiun dengan komponen horizontal kosong, karena data yang diunduh hanya komponen vertikal.
Layanan pemilih fase pembelajaran mesin memerlukan ketiga komponen, jadi angka ini adalah batas bawah untuknya. Templat
menemukan 29 dari 360 peristiwa setelah 12 jam pertama yang terlewat oleh detektor, sebagian karena kebetulan. Keduanya
dicoba dengan skrip yang bukan bagian dari pemutaran ulang ini.

## Yang tidak dibandingkan

NonLinLoc dan PRIDE PPP-AR dijalankan sebagaimana dirilis. Fungsi Green tensor momen diperiksa terhadap solusi analitik
(`test_greens.py`), bukan terhadap kode lain. Metode lokasi sumber dari amplitudo, gas, lahar, dan termal tidak memiliki
padanan di ObsPy; pengujiannya memakai sumber sintetis.
