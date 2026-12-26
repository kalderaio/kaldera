<!-- Translated from ../../analysis/correlate.md version 247a2de7a736 -->

# Korelasi

Korelasi menempatkan pengukuran apa pun dari sebuah gunung api pada satu sumbu waktu, sehingga orang dapat melihat apa
yang bergerak bersama dan dengan jeda berapa lama. Sebuah susunan disimpan sebagai **papan** (untuk satu gunung api)
atau **templat** (untuk gunung api mana pun).

Aplikasi konsolnya ada di `console/apps/correlate`. Aplikasi ini tidak punya layanan sendiri: peramban membaca setiap
pengukuran dari layanan pemiliknya, dengan hak orang yang melihat, dan papan disimpan oleh layanan log pengamatan
(`platform/internal/obslog/boards.go`, kontrak `contracts/openapi/obslog.yaml`, rute `/v1/boards`).

## Papan

| Bagian | Isinya |
|---|---|
| Lajur | Satu bidang gambar dengan satu sumbu tegak. Seri dengan satuan berbeda di satu lajur masing-masing digambar dari nilai terendah ke tertinggi; tidak pernah ada sumbu kedua. |
| Seri | Satu pengukuran di satu tempat, digambar sebagai batang, garis, atau titik: sesuai pengukuran, sebagai jumlah kumulatif, sebagai perubahan sejak awal, atau sebagai rata-rata 7 langkah terakhir. Seri dapat digambar beberapa langkah lebih lambat atau lebih awal. |
| Tanda | Tingkat aktivitas, erupsi, yang terlihat pengamat, dan kunjungan stasiun, di atas lajur. |
| Pembanding | Periode lain yang sama panjang, ditumpangkan dengan garis putus-putus: periode tepat sebelumnya, setahun sebelumnya, sebelum sebuah erupsi, atau dari tanggal pilihan. |
| Hubungan | Dua seri, dan jeda saat keduanya dibandingkan. |
| Catatan | Teks pada rentang waktu, diberi nomor di papan. |

Lajur berbagi tinggi jendela, sehingga papan sampai sekitar enam lajur tidak perlu digulir di laptop. Seret sebuah seri ke
lajur lain untuk menggambar keduanya di sana. Seret melintasi lajur, atau tahan Shift dengan tombol panah pada penunjuk
waktu, untuk memilih rentang: perbesar atau tulis catatan. Urungkan dan ulangi memakai Ctrl atau Cmd dengan Z, dan
dengan Shift dan Z. Papan disimpan sebagai gambar dari tombol unduhnya, dan nilainya sebagai CSV dari menu
**Lainnya**.

## Pengukuran

Jumlah dan energi gempa per jenis, RSAM, reduced displacement, perubahan kecepatan seismik, letusan infrasonik, tilt,
baseline, GNSS, EDM, fluks SO₂, rasio gas, area kamera termal, daya radiasi, hujan, dan setiap aliran skalar lain di
arsip. Aliran dari sensor baru muncul dengan sendirinya. Pengukuran yang tidak boleh dibaca seseorang tidak ditawarkan;
di papan yang dibagikan, lajurnya menyatakan hal itu dan lajur lain tetap digambar.

Setiap langkah (jam, hari, atau minggu menurut zona waktu gunung api) berisi satu nilai: jumlah untuk cacah gempa, energi,
dan hujan, median untuk RSAM, reduced displacement, dan rasio gas, nilai tertinggi untuk suhu dan daya radiasi, dan
rata-rata untuk yang lain. Celah tetap celah. Secara bawaan jendela sampai 14 hari memakai jam dan yang lebih panjang
memakai hari.

- Satu jendela paling lama 366 hari. Langkah jam ditolak di atas 31 hari.
- RSAM berasal dari seri ringkas arsip, yang memuat nilai terkecil dan terbesar setiap potongan waktu. Titik tengah
  keduanya mewakili potongan itu, sehingga nilai harian mendekati, tetapi tidak persis sama dengan, median semua sampel.
- Letusan dihitung nol jika tidak ada yang terdeteksi, juga saat array sedang mati.

## Hubungan

Kekuatannya adalah korelasi peringkat Spearman, dari -1 sampai 1. Nilainya dihitung pada setiap jeda sampai seperempat
jendela (paling banyak 72 jam, 30 hari, atau 12 minggu). Langkah yang masih berjalan tidak diikutkan.

Hubungan hanya dilaporkan jika kebetulan bukan penjelasan yang masuk akal:

- Langkah yang berdekatan saling mirip, sehingga jumlah langkah dikurangi menjadi jumlah langkah bebas yang setara
  (Bartlett). Panel menampilkan kedua angka itu.
- Mencoba banyak jeda atau pasangan menemukan kecocokan karena kebetulan, sehingga ambang 5% dibagi dengan jumlahnya
  (Bonferroni).
- Nilainya atau perubahannya dari langkah ke langkah boleh menunjukkannya, dan ambangnya dibagi dua karena ada dua
  kesempatan.
- Kurang dari 20 langkah saat keduanya terukur tidak memberi jawaban.

Panel memberi peringatan jika kedua seri hanya bergeser sepanjang periode, jika pengukuran harian dibandingkan per jam,
dan jika hujan diukur tetapi tidak ada di papan. Panel tidak pernah mengatakan bahwa yang satu menyebabkan yang lain.

Yang tidak dilakukan: hubungan yang muncul dan hilang di dalam jendela (korelasi bergerak), lebih dari dua seri
sekaligus, atau prakiraan.

## Papan dan templat

Papan baru milik orang yang membuatnya dan hanya terlihat olehnya, sampai dibagikan. Setelah itu semua yang dapat
membuka aplikasi ini dapat membuka dan menyalinnya; pemiliknya dan peninjau dapat mengubahnya. Dua orang yang menyimpan
papan yang sama tidak saling menimpa: yang kedua diberi tahu, dan dapat menyimpan salinan.

Templat menyimpan lajur, gaya, pasangan, dan panjang waktu, tanpa gunung api, tanggal, pembanding, atau catatan. Di
gunung api lain, setiap seri memakai stasiun yang sama jika ada, jika tidak stasiun pada urutan yang sama dalam daftar,
dihitung dari puncak ke luar. Yang tidak diukur di gunung api itu disebutkan dan tidak disertakan. Lima templat sudah
tersedia (`console/apps/correlate/src/model/templates.ts`).

| Izin | Siapa | Untuk apa |
|---|---|---|
| `obslog.boards.read` | viewer | Membuka papan yang dibagikan |
| `obslog.boards.write` | contributor | Menyimpan papan dan templat, dan membagikannya |
| `obslog.boards.manage` | reviewer | Mengubah atau menghapus papan bersama milik orang lain |

## Menambah pengukuran

Tambahkan satu entri ke `SOURCES` di `console/apps/correlate/src/api/sources.ts`: di mana diukur, cara membacanya,
satuannya, dan cara nilai satu langkah dibuat. Tambahkan labelnya ke kedua berkas pesan, dan izinnya ke aplikasi di
`console/apps/correlate/src/index.tsx`, lalu jalankan `go run ./platform/tools/contractgen`.
