<!-- Translated from ../../console/overview.md version fcb7eb57f4d3 -->

# Konsol

Konsol web untuk platform. Seperti konsol penyedia cloud, konsol ini adalah sebuah shell dengan menu Layanan, dan setiap
layanan (stasiun, jaringan, data, identitas…) adalah aplikasi tersendiri dengan halamannya sendiri. Aplikasi bawaan
dikompilasi ke dalam konsol; aplikasi pihak ketiga dipasang saat konsol berjalan dari sebuah manifes dan berjalan di
dalam sandbox ([build-an-app.md](build-an-app.md)).

## Menjalankannya

Jalankan platform terlebih dahulu (`make demo`, lihat [running.md](../getting-started/running.md)), atau hanya
konsolnya dengan layanan yang sudah berjalan:

```sh
make console-dev       # localhost:5173
```

Vite meneruskan setiap jalur `/api/<service>` ke layanannya (daftarnya ada di `console/vite.config.ts`), sehingga
peramban tidak pernah memerlukan CORS. Di produksi, nginx milik konsol melakukan hal yang sama. Masuklah dengan akun IAM
(pengembangan: `admin@kaldera.local` / `dev-admin-password-123`).

## Arsitektur

Satu workspace npm. Host di `src/` hanya merangkai shell dengan aplikasi dan pengaturan instalasi ini.

```
console/
  src/                    the host: main.tsx, apps.ts (first-party app list), config.ts (region, projects)
  packages/
    ui/        @openkaldera/ui        design system: layout, primitives, tables, forms, feedback, charts, map, diagrams
    i18n/      @openkaldera/i18n      message catalogues, formatting by language, the hard-coded-text check
    sdk/       @openkaldera/sdk       typed platform client: requests, session, schemas, React Query hooks
    registry/  @openkaldera/registry  registry domain kit: network document, write API, record dialogs, live player
    app-sdk/   @openkaldera/app-sdk   the app contract: defineApp, shell hooks, manifests, scopes, iframe bridge
    shell/     @openkaldera/shell     the frame: top bar, Services menu, routing, error isolation, sign-in, help
    wavecharts/ @openkaldera/wavecharts helicorder and seismogram charts for analysis
  apps/<id>/   @openkaldera/app-<id>  one package per first-party app
  dev-apps/                         example third-party apps, served at /dev-apps/ by the dev server only
```

Ketergantungan mengarah ke satu arah: `ui` ← `sdk` ← `registry`; `app-sdk` berdiri sendiri; `shell` memakai semuanya;
aplikasi memakai `ui`, `sdk`, `app-sdk`, dan, jika menampilkan data registri, `registry`. Aplikasi tidak pernah
mengimpor aplikasi lain.

### Shell

- **Bilah atas:** beranda konsol (logo dengan nama observatorium dari Pengaturan, atau "kaldera" jika belum diisi), menu
  **Layanan**, pencarian (⌘K), gunung api, bantuan, notifikasi, dan menu akun (foto profil, preferensi, keluar). Bilah hanya
  menampilkan foto orang tersebut; alamat emailnya muncul di dalam menu akun, tidak terus-menerus di layar. Pemilih
  proyek disembunyikan (`showProjects`) sampai proyek membatasi apa yang dikembalikan layanan.
- **Gunung api:** setiap halaman tentang satu gunung api menampilkan gunung api yang dipilih di sini, dengan tingkat
  aktivitasnya di dalam daftar. Pilihan itu terbawa dari aplikasi ke aplikasi, diingat, dan ada di alamat (`?volcano=`),
  sehingga tautan yang dibagikan membuka gunung api pengirimnya. Jika hanya ada satu gunung api, tampilannya berupa nama
  biasa; halaman yang tidak tentang gunung api tertentu menampilkan "Semua gunung api". Di ponsel, pilihan ini tetap
  berada di bilah atas, di samping menu Lainnya yang memuat asisten dan bantuan; pada layar yang lebih sempit dari
  360 px, pilihan ini pindah ke menu tersebut. Lihat [build-an-app.md](build-an-app.md#halaman-tentang-satu-gunung-api).
- **Zona waktu:** setiap orang memilih zona waktu yang dipakai konsol, dari ikon jam di samping gunung api atau dari
  Preferensi di menu akun, bersama tema dan bahasa: waktu setempat gunung (bawaan), UTC, atau waktu komputernya. Peramban mengingat pilihan itu, dan halaman
  serta grafik yang sedang terbuka langsung mengikutinya. Halaman yang tidak tentang gunung api memakai zona observatorium
  dari Pengaturan. Kolom isian waktu menyebutkan zona yang dipakainya. Sebagian waktu tetap memakai zonanya sendiri apa
  pun pilihannya: pemberitahuan penerbangan dan hari yang dihitung layanan dalam UTC tetap UTC; giliran jaga, laporan,
  jumlah kegempaan, dan papan korelasi tetap memakai zona gunung api. Ekspor tidak dikonversi. Lihat
  [build-an-app.md](build-an-app.md#waktu).
- **Kotak masuk** (`/inbox`, `packages/shell/src/inbox`): notifikasi 90 hari terakhir, yang disimpan layanan alarms,
  dengan pencarian, filter, dan status baca per orang. Ikon lonceng menautkan ke sana. Semua yang dikirim aplikasi
  dengan `notify` disimpan di sana. Lihat [alarms.md](../duty/alarms.md#kotak-masuk).
- **Menu Layanan:** setiap aplikasi dikelompokkan menurut lapisan yang ditanganinya (infrastruktur lapangan,
  konektivitas, akuisisi, aliran data, layanan data, aplikasi, platform), dengan pencarian, favorit, dan yang baru
  dikunjungi. Lapisannya adalah lapisan di [fault-isolation.md](../architecture/fault-isolation.md).
- **Kerangka aplikasi:** setiap aplikasi mendapat navigasi samping, breadcrumb, area notifikasi, dan pembatas galat
  (error boundary) sendiri. Jika sebuah aplikasi mengalami galat, hanya area kontennya yang menampilkan galat itu.
- **Bantuan:** panel bantuan (`?`) dan aplikasi Pusat bantuan. Buku pedoman operasi adalah berkas Markdown di
  `packages/shell/src/help/runbooks/`, yang disertakan saat membangun. Panel ini mengarah ke `/help?from=<app>`, yang
  mendahulukan topik dan pintasan aplikasi tersebut. Pusat bantuan (`apps/help`) memuat panduan, referensi peristiwa
  (tipe, kode, dan warna diambil langsung dari `/v1/event-types`, masing-masing dengan gelombang skematis yang digambar
  dengan kode), buku pedoman operasi, pintasan setiap aplikasi (dari `appHelp()` milik shell), dan glosarium. Isinya
  berupa data bertipe di `apps/help/src/content` dengan bahasa Inggris dan Indonesia berdampingan; pencariannya berjalan
  di peramban dan menyimpan kueri di URL (`?q=`).

### Aplikasi bawaan

| Aplikasi | Jalur | Kelompok menu |
|---|---|---|
| Papan situasi | `/overview` | Platform |
| Identitas & akses | `/access` | Platform |
| Audit | `/audit` | Platform |
| Pengaturan platform | `/settings` | Platform |
| Katalog aplikasi | `/catalog` | Platform |
| Pusat bantuan | `/help` | Platform |
| Pengembang | `/developer` | Platform |
| Log | `/logs` | Platform |
| Jaringan & lokasi | `/network` | Infrastruktur lapangan |
| Aset | `/assets` | Infrastruktur lapangan |
| Kembaran digital | `/twin` | Infrastruktur lapangan |
| Stasiun | `/stations` | Akuisisi |
| Gateway | `/gateways` | Akuisisi |
| Pembaruan agen | `/updates` (peluncuran per cincin, rilis) | Akuisisi |
| Akuisisi | `/acquisition` | Akuisisi |
| Kesehatan aliran | `/stream-health` | Aliran data |
| Gelombang langsung | `/live` | Aliran data |
| Kamera | `/cameras` (dinding, video langsung, galeri, penyimpanan) | Aliran data |
| Penjelajah data | `/data` | Aliran data |
| Survei & dataset | `/surveys` | Aliran data |
| Kesehatan layanan | `/services` | Layanan data |
| Aliran peristiwa | `/event-streams` | Layanan data |
| Penyimpanan | `/storage` | Layanan data |
| Erupsi | `/eruption` | Aplikasi |
| Peristiwa seismik | `/picker` | Aplikasi |
| Penilaian aktivitas | `/assessment` | Aplikasi |
| Amplitudo & spektrum | `/rsam` | Aplikasi |
| Aplikasi tenant | `/apps` | Aplikasi |
| Alarm & piket | `/alarms` | Aplikasi |
| Asisten | `/assistant` | Aplikasi |
| Penerbangan | `/aviation` | Aplikasi |
| Siaran | `/broadcast` | Aplikasi |
| Deformasi | `/deformation` | Aplikasi |
| Prakiraan | `/forecast` | Aplikasi |
| Geokimia gas | `/gas` | Aplikasi |
| Infrasonik | `/infrasound` | Aplikasi |
| Lahar & hujan | `/lahar` | Aplikasi |
| Notebook | `/notebooks` | Aplikasi |
| Log pengamatan | `/obslog` | Aplikasi |
| Korelasi | `/correlate` | Aplikasi |
| Perencana | `/planner` | Aplikasi |
| Gempa berulang | `/similarity` | Aplikasi |
| Termal | `/thermal` | Aplikasi |
| Halo dunia | `/hello-world` (hanya dalam build pengembangan: templat untuk aplikasi baru) | Aplikasi |

Halaman setiap aplikasi merupakan bundel tersendiri dan dimuat saat pertama kali dibuka. Aplikasi dapat mengalihkan
alamat lama ke alamat baru (`redirects` dalam definisinya), seperti yang dilakukan Jaringan untuk halaman fasilitas yang
lama.

## Menguji

```sh
cd console
npm run typecheck
npm test
npm run build          # atau: make console-build
```

Selain pengujian unit, rangkaian ini mencakup:

- `packages/i18n/src/i18n.test.ts`: setiap katalog memiliki kunci yang sama dalam bahasa Inggris dan Indonesia, setiap
  pesan dapat diurai, dan tidak ada JSX di `packages/` atau `apps/` yang memuat teks yang ditulis langsung
  (`node packages/i18n/test/scan.mjs` mendaftarnya).
- `src/test/a11yPages.tsx` (dijalankan oleh `a11y.en.test.tsx` dan `a11y.id.test.tsx`): setiap halaman dari setiap
  aplikasi bawaan, dalam kedua bahasa, dirender di dalam shell dengan respons yang direkam dari platform pengembangan
  dan diperiksa dengan axe-core. Pengujian ini juga gagal jika sebuah aplikasi mengalami crash.
- Pengujian yang hanya memakai papan ketik untuk menu Layanan, dialog, tabel, dan tab.

`packages/i18n/tools/extract.mjs <file> <catalog> <import>` memindahkan string sebuah halaman ke dalam katalog (sebagai
titik awal: periksa kuncinya dan pisahkan kalimatnya secara manual).

## Belum dikerjakan

- **Perutean wilayah dan proyek.** Panggilan API menuju proxy `/api` milik konsol ini sendiri; perutean per wilayah
  menunggu pengelola sumber daya.
- **Katalog aplikasi bersama.** Pemasangan berlaku per peramban sampai layanan katalog mengimplementasikan
  `InstalledAppStore`.
- **Pengujian peramban ujung ke ujung di CI.** Saat ini pemeriksaan setiap halaman dengan Chrome headless dijalankan
  secara manual.
