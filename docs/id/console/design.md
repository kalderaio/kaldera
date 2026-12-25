<!-- Translated from ../../console/design.md version 2754e3be2536 -->

# Aturan desain

## Sistem desain

`@openkaldera/ui`: bilah atas gelap, kanvas terang, panel putih bersudut lembut, tindakan utama berwarna biru. Inter
(variabel) adalah huruf untuk teks dan JetBrains Mono huruf untuk kode. Teks isi berukuran 14px; tidak ada teks di bawah
12px (diuji). Warnanya berasal dari lambang kaldera (`console/public/kaldera-mark.svg`): warna aksennya adalah indigo
dari lambang itu (`#3B5BDB`, periwinkle `#8FA3FF` di tema gelap), dan warna suksesnya adalah teal dari lambang yang
sama. Bilah atas berwarna midnight di kedua tema dan memiliki token `chrome-*` sendiri serta cincin fokus periwinkle,
karena aksen indigo terlalu gelap untuk terlihat di atasnya.

| Kebutuhan | Komponen |
|---|---|
| Kerangka halaman | `AppLayout`, `SideNavigation`, `BreadcrumbGroup` (dipakai oleh shell) |
| Judul | `PageHeader` (mendaftarkan judulnya untuk breadcrumb), `Header` |
| Menyalin dan menyimpan grafik | `FigureButton` (sudah ada di `ChartPanel`, `CardHeader`, `PanelSection`, dan `TimeSeriesChart`) |
| Halaman analisis setinggi layar | `Workspace`, `ChartStack`, `FillHeight` |
| Panel dan tata letak | `Container`, `SpaceBetween`, `ColumnLayout`, `KeyValuePairs`, `Tabs` |
| Daftar | `Table`/`Th`/`Td`, `Pager` dengan `usePaged`, `When` untuk tanggal |
| Memilih | `Select` untuk satu, `MultiSelect` untuk beberapa, `ListFilter` dengan `textMatches` di atas daftar atau tabel yang panjang |
| Formulir | `Field`, `inputClass`, `Checkbox`, `Toggle`, `Button` (primary, secondary, ghost, danger, loading) |
| Umpan balik | `Alert`, `Flashbar`, `Spinner`, `Loading`, `EmptyState`, `ErrorState`, `Dialog`, `Drawer` |
| Status | `Verdict`, `StatusBadge`, `StatusGlyph`, `Status`, `Badge`, `StatTile` |
| Tampilan data | `TimeSeriesChart` (uPlot, canvas, dimuat saat diperlukan), `Donut`, `Sparkline`, `GeoMap`, `FloorPlan`, `Pipeline`, `Timeline` |

Aturan: satu tombol utama per tampilan; status selalu memiliki label teks, tidak pernah hanya warna; warna berasal dari
token semantik di `packages/ui/src/styles.css` (`bg-surface`, `text-fg-muted`, `text-bad`), dan setiap pasangan teks
diperiksa terhadap kontras WCAG AA di kedua tema oleh sebuah pengujian (`packages/ui/src/contrast.test.ts`, yang juga
memeriksa batas kontrol, cincin fokus, dan indikator pada 3:1).

Tombol tersedia dalam varian `primary`, `secondary` (bawaan), `ghost`, `link`, `danger` (bertanya dahulu), dan
`destructive` (konfirmasi berwarna penuh di dalam dialog itu), dengan ukuran `sm` 32 px, `md` 36 px, dan `lg` 44 px
(target sentuh). Tautan yang berperan sebagai tombol memakai `buttonClass(variant, size)`. Fokus ditandai dengan satu
cincin aksen 2 px berjarak 2 px, mengikuti bentuk setiap elemen.

Status memiliki empat nilai, `ok`, `late`, `stopped`, dan `unknown`, yang di mana pun ditampilkan dengan warna, bentuk
ikon, dan teks; unknown berwarna abu-abu, tidak pernah hijau. Apa pun yang berbasis waktu mengambil keadaan dan
kata-katanya ("tertinggal 3 dtk", "berhenti 12 mnt lalu") dari `packages/ui/src/freshness.ts`: aliran gelombang dianggap
terlambat setelah 30 s dan berhenti setelah 120 s, heartbeat stasiun setelah 90 s dan 300 s, laporan gateway setelah 15
s dan 30 s. Mengubah ambang di sana mengubah semua aplikasi.

Halaman operasional menjawab, dari atas ke bawah: adakah bagian yang tidak terpantau, di mana dan mengapa, sejak kapan,
dan apa langkah berikutnya. Halaman ini disusun sebagai kesimpulan, visual ringkasan, daftar, lalu rincian. Tempat
ditampilkan di peta (`GeoMap`), jalur data di `Pipeline` dengan hop pertama yang gagal ditandai, banyak hal serupa dalam
matriks status, dan perubahan terhadap waktu dalam sparkline atau linimasa. Penghitung mentah, JSON, dan stempel waktu
lengkap tetap berada di tampilan rincian dan tooltip. Papan situasi memiliki mode layar dinding (`/overview?wall=1`)
untuk layar di kantor dan pos.

Halaman tempat seseorang mengubah pengaturan sambil mengamati grafik adalah `Workspace`: bilah berisi judul, stasiun
atau gunung api, dan rentang waktu selalu terlihat, pengaturan terperinci ada di panel samping, grafik memakai tinggi
yang tersisa (`ChartStack` membaginya dan dapat memperbesar salah satunya), dan tabel ditempatkan di panel di bawahnya.
Mulailah dengan sedikit grafik yang diperlukan kebanyakan orang dan biarkan mereka mengaktifkan sisanya. Beri judul
dengan nama pendek dari menu; pertanyaan yang dijawabnya dan satu kalimat penjelasan ditaruh di `about`, di balik ikon
info, sehingga bilah tetap satu baris. Jangan mengulang tautan menu sebagai tab selama menu terbuka
(`useSideNavigationShown`). Ringkasan, daftar, formulir, dan laporan dibaca dari atas ke bawah dan tetap dapat digulir.

Sebuah jaringan bisa memiliki seratus stasiun dan beberapa ratus kanal, jadi halaman tidak boleh menganggap jumlahnya
sedikit. Jangan membuat satu tombol, kotak centang, atau isian per stasiun: gunakan `Select` (otomatis mendapat kotak
pencarian bila pilihannya lebih dari 12) atau `MultiSelect`, yang hanya memakan tempat satu isian sepanjang apa pun
daftarnya. Daftar dan tabel yang panjang memakai `ListFilter` dan `usePaged`, dengan stasiun yang perlu perhatian di
urutan pertama. `StatusMatrix` sudah memiliki pencarian dan "Hanya yang bermasalah". Grafik memberi warna pada beberapa
deret saja, yang dipilih atau yang terkuat, dan menggambar sisanya dengan abu-abu. Coba halaman baru dengan 100 stasiun.

Setiap grafik dapat disalin sebagai gambar atau disimpan sebagai PNG (untuk salindia) atau SVG (dapat disunting, teks
tetap berupa teks). `FigureButton` menggambar ulang bagian terdekat, atau elemen yang ditandai `data-figure-root`,
dengan warna terang kecuali jika pembaca mematikannya, dan menambahkan nama halaman, observatorium, dan waktu UTC di
bawahnya. Tombol ini muncul dengan sendirinya pada kartu yang berisi grafik. Tandai apa yang hanya untuk layar
(petunjuk, pembacaan nilai) dengan `data-figure-skip`, dan tombol di sebuah header dengan `data-figure-actions`, yang
mempertahankan legenda di antara tombol-tombol itu. Canvas WebGL harus menggambar frame-nya ketika menerima
`CAPTURE_EVENT`. Peramban hanya mengizinkan penyalinan gambar melalui HTTPS atau di localhost; di tempat lain menu
menawarkan unduhan.

Halaman yang grafiknya perlu ditafsirkan mendapat panduan: topik bantuan dengan `pages`, dua sampai empat topik pendek.
Jelaskan apa arti sumbu, warna, dan garisnya, apa yang biasanya ditunjukkan sebuah perubahan, dan apa lagi yang dapat
menyebabkannya. Halaman daftar, formulir, dan pengaturan tidak memerlukannya; bantuannya tetap di panel bantuan.

Aksesibilitas (WCAG 2.2 AA): tautan lompat, landmark, satu h1 per halaman, fokus yang terlihat, gerakan yang dikurangi,
dan pola WAI-ARIA untuk menu, dialog, tab, tabel, dan palet perintah. Grafik memiliki nama, ringkasan teks, kursor papan
ketik, dan tombol alih "Lihat sebagai tabel".
