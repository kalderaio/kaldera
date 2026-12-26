<!-- Translated from ../../console/build-an-app.md version fbfec554fe21 -->

# Membuat aplikasi

## Aplikasi bawaan

1. Salin `apps/hello-world` ke `apps/<id>` dan isi `"name": "@openkaldera/app-<id>"` di `package.json`-nya. Templat ini
   berlisensi Apache-2.0; isi `license` dan ganti `LICENSE` jika aplikasi Anda memakai lisensi lain.
2. Ubah `src/index.tsx`:

   ```tsx
   import { lazy } from "react";
   import { Gauge } from "lucide-react";
   import { defineApp } from "@openkaldera/app-sdk";
   import { tiltMessages } from "./messages";

   const Home = lazy(() => import("./Home").then((m) => ({ default: m.Home })));

   export const app = defineApp({
     id: "tilt",                       // sekaligus URL-nya: /tilt
     messages: tiltMessages,           // appName, appDescription, dan kunci navigasi, dalam en dan id
     category: "streams",              // tempatnya di menu Layanan
     layer: "streams",                 // lapisan yang diamatinya
     version: "1.0.0",
     icon: Gauge,
     permissions: ["fdsnws.streams.read", "fdsnws.stations.read"], // setiap izin yang dipakai halamannya
     routes: [{ path: "", element: <Home /> }, { path: ":station", element: <Home /> }],
     navigation: [{ text: "navOverview", path: "" }], // sebuah kunci di katalog
   });
   ```

   dan `src/messages.ts`:

   ```ts
   import { defineMessages } from "@openkaldera/app-sdk";

   export const tiltMessages = defineMessages("app.tilt", {
     en: { appName: "Tilt", appDescription: "Tilt vectors per station.", navOverview: "Overview",
           stations: "{count, plural, one {# station} other {# stations}}" },
     id: { appName: "Kemiringan", appDescription: "Vektor kemiringan per stasiun.", navOverview: "Ringkasan",
           stations: "{count, plural, other {# stasiun}}" },
   });
   ```

3. Tambahkan `"@openkaldera/app-<id>": "0.1.0"` ke `console/package.json`, daftarkan aplikasi di `src/apps.ts`, lalu
   jalankan `npm install`.

Di dalam halaman:

- `useShell()` memberikan proyek, wilayah, dan pengguna saat ini, serta `navigate` dan `notify`. `useAppNavigate()`
  bernavigasi relatif terhadap aplikasi.
- `@openkaldera/sdk` memanggil platform dengan sesi pengguna dan memvalidasi setiap respons.
- `@openkaldera/ui` memberikan kerangka halaman dan komponen (di bawah), sehingga aplikasi tampak seperti aplikasi
  lainnya.
- Teks berasal dari katalog aplikasi: `const t = useT(tiltMessages); t("stations", { count })`. Kalimat yang memuat kode
  atau tautan di dalamnya memakai `useRich` dengan tag (`"Copy <code>x</code>"`). Angka, tanggal, byte, dan durasi
  memakai `formatNumber`, `formatDateTime`, `formatBytes`, `formatSeconds`, yang mengikuti bahasa pengguna. Pakai CSS
  logis (`ps-4`, `text-end`), bukan kiri dan kanan. Bahasanya adalah Inggris (bawaan) dan Indonesia; pengguna memilihnya
  di Preferensi pada menu akun, dan pilihan itu disimpan per peramban (`localStorage` `kal.locale`, dicerminkan ke `<html lang>`). Waktu
  mengikuti zona yang dipilih pengguna ([Waktu](#waktu)). Aplikasi pihak ketiga mendapat `locale` dalam konteks bridge.
- Ekspor berjalan di server (`downloadExport` dengan `waveformExportUrl` atau `observationsExportUrl`); jangan pernah
  menyusun CSV di peramban.
- Deret waktu memakai `TimeSeriesChart`, yang mengambil satu titik per piksel dan menggambar selubung min/maks, sehingga
  lonjakan singkat tidak pernah hilang karena perataan. Celah data tampil sebagai garis yang terputus, tidak pernah
  diinterpolasi. Memperbesar dan menggeser akan mengambil ulang data pada tingkat rincian yang baru, dan data lama tetap
  di layar selama pemuatan.
- Awali dengan gambaran keadaan ([design.md](design.md)): kesimpulan, ubin, grafik; tabel dan rincian muncul saat
  pengguna menelusuri lebih dalam.
- Rute dengan `layout: "workspace"` digambar dari tepi ke tepi, tanpa breadcrumb atau padding (Picker memakainya);
  halaman itu harus menyediakan sendiri jalan kembalinya. Gambarlah dengan `Workspace` dari `@openkaldera/ui`, dan isi
  `contentWidth: "full"`. `help` dalam definisi (`AppHelp`: ringkasan, topik, pintasan dengan `group` opsional) mengisi
  panel bantuan dan Pusat bantuan. Topik yang memiliki `pages` (jalur rute) juga memberi halaman-halaman itu ikon buku,
  "Cara membaca", yang membuka topik tersebut di samping grafik. `useShell().openHelp()` membuka bantuan dari kontrol
  milik aplikasi sendiri.

### Halaman tentang satu gunung api

Gunung api dipilih di bilah atas konsol, sehingga aplikasi tidak memiliki pemilih sendiri. Isi `volcano` di `defineApp`,
atau pada sebuah rute jika berbeda dari aplikasinya:

| Nilai | Halaman |
| --- | --- |
| `true` | tentang satu gunung api, yang disimpan shell di `?volcano=`: bacalah dari sana |
| `"path"` | memuat id gunung api di jalurnya (`volcanoes/:id`) |
| `false` (bawaan) | tidak tentang satu gunung api; bilah menampilkan "Semua gunung api" |

Shell menambahkan `?volcano=` jika sebuah tautan tidak memilikinya, dari gunung api yang terakhir dipakai, sebelum
menggambar halaman. Berpindah gunung api mempertahankan jendela waktu dan membuang sisa kueri; dari halaman sebuah
catatan, perpindahan itu naik ke daftar tempat catatan tersebut dibuka. Fungsi pembantu di `@openkaldera/registry`:

- `useChosenVolcano(list, preferred)` mencari gunung api dari alamat di daftar milik aplikasi sendiri. Jika tidak ada,
  tampilkan `VolcanoMissing`; jangan pernah beralih ke gunung api lain tanpa memberitahukannya.
- `useRecordVolcano(id)` pada halaman sebuah catatan membuat bilah mengikuti gunung api catatan itu.
- `PerVolcano` memulai ulang halaman yang menyimpan keadaan (draf, pilihan) ketika gunung api berubah.

Halaman yang membandingkan beberapa gunung api, dan formulir yang menjadikan gunung api sebagai isian catatan, tetap
memakai kontrolnya sendiri.

### Waktu

Setiap orang memilih zona waktu yang dibacanya, sehingga aplikasi tidak pernah memilih sendiri. Fungsi pembantunya ada
di `@openkaldera/app-sdk`:

- `formatDateTime`, dan `When` dari `@openkaldera/ui`, memakai zona yang dipilih. Komponen yang memformat waktu tanpa
  `useT` memanggil `useDisplayZone()` agar digambar ulang saat pilihannya berubah. Berikan zona sebuah gunung api jika
  barisnya tentang gunung api lain.
- `useInputZone()` melayani kolom waktu di formulir: `show` mengisi kolom, `read` mengubah isian menjadi waktu yang
  pasti, dan `label` menambahkan zona ke nama kolom. Zona saat formulir dibuka tetap dipakai sampai formulir ditutup.
- Berikan `timeZone` hanya untuk waktu yang tidak boleh mengikuti pilihan, misalnya pemberitahuan penerbangan atau hari
  yang dipotong layanan dalam UTC, dan sebutkan zonanya di sampingnya. Tanggal tanpa jam (`2026-12-01`) tidak pernah
  digeser.

### Izin yang dideklarasikan aplikasi

Setiap aplikasi mendaftar izin yang dipakai halamannya, dengan nama dari `contracts/authz/permissions.yaml`
(`<service>.<resource>.<verb>`): aplikasi konsol di `permissions` pada `defineApp`-nya (daftar literal), aplikasi
eksternal di `permissions` pada `manifest.json`-nya, layanan tenant di `permissions` pada `service.yaml`-nya. Untuk
aplikasi bawaan dan layanan tenant, manifes ini adalah satu-satunya sumber: `scripts/tools/authz-model.sh` (contractgen)
membacanya, memeriksa setiap nama, dan menulis registri `platform/internal/authz/apps.json`, yang dikompilasi ke dalam
setiap layanan. Registri ini menyimpan seluruh `service.yaml` setiap layanan tenant, yang disajikan `GET /v1/catalog`
milik dataapi kepada halaman Aplikasi tenant, sehingga layanan baru tampil di daftar setelah dataapi dibangun ulang.
Aplikasi eksternal didaftarkan saat platform berjalan: pemilik platform mendaftarkan aplikasi di IAM (`POST /v1/apps`,
izin `iam.apps.manage`), yang menyetujui izin yang dideklarasikan manifesnya dan menolak izin yang tidak pernah
didelegasikan. `GET /v1/apps` memuat kedua jenis aplikasi, dan setiap layanan mengambil daftar aplikasi eksternal secara
berkala.

Token yang dipertukarkan untuk sebuah aplikasi (`POST /v1/tokens:exchange` di IAM dengan aplikasi sebagai `audience`)
berbicara atas nama orangnya, tetapi pemeriksaan dengan token itu hanya lolos jika orang tersebut memegang izinnya dan
aplikasi mendeklarasikannya. Karena itu, izin untuk panggilan baru di sebuah aplikasi harus ditambahkan ke manifesnya;
jika tidak, panggilan itu ditolak dengan 403 untuk token hasil pertukaran. IAM hanya mempertukarkan token untuk aplikasi
yang terdaftar, sehingga aplikasi eksternal yang dipasang dari URL tetapi tidak terdaftar dapat menampilkan halaman,
tetapi tidak dapat memanggil apa pun.

## Aplikasi pihak ketiga

Aplikasi pihak ketiga adalah halaman web apa pun ditambah sebuah manifes. Aplikasi ini tidak memerlukan akses ke
repositori ini.

```json
{
  "manifestVersion": 1,
  "id": "tilt-viewer",
  "name": "Tilt viewer",
  "description": "Tilt plots for one station.",
  "version": "1.0.0",
  "publisher": "Example lab",
  "category": "streams",
  "entry": "index.html",
  "integrity": "sha256-<base64 SHA-256 of the entry document>",
  "permissions": ["fdsnws.streams.read"]
}
```

Di dalam aplikasi, berkomunikasilah dengan konsol melalui bridge:

```ts
import { connectToShell } from "@openkaldera/app-sdk/bridge";

const shell = connectToShell();
const ctx = await shell.getContext();                 // aplikasi, proyek, wilayah, pengguna, tema
const { token } = await shell.getToken();             // berumur pendek; hanya untuk izin yang dideklarasikan
await shell.notify("success", "Saved");
await shell.navigate("/stations/ST01");
```

Aturan yang ditegakkan konsol:

- Aplikasi berjalan di `<iframe sandbox="allow-scripts allow-forms">` tanpa same-origin, sehingga tidak dapat membaca
  penyimpanan, cookie, atau DOM milik konsol. Pesan hanya diterima dari frame aplikasi itu sendiri.
- Dokumen entri harus cocok dengan nilai `integrity` di manifes; jika tidak, aplikasi tidak dimuat.
- Token hanya lolos pemeriksaan untuk izin yang disetujui bagi aplikasi **dan** dipegang pengguna. Izin administrasi
  tidak pernah didelegasikan. Token berasal dari pertukaran token IAM; token milik pengguna sendiri tidak pernah
  diserahkan kepada aplikasi.
- Permintaan navigasi harus berupa jalur konsol. Jumlah notifikasi dibatasi per satuan waktu.
- Dalam build produksi, origin aplikasi harus tercantum di `VITE_APP_ORIGINS` saat membangun (nilainya masuk ke
  `frame-src` dan `connect-src` dalam content security policy). Sajikan dokumen entri dan manifes dengan CORS yang
  mengizinkan origin konsol, karena konsol mengambil keduanya untuk memeriksa integritas.

## Memasang aplikasi pihak ketiga

Buka **Katalog aplikasi** → **Pasang aplikasi** dan masukkan URL manifes. Untuk pengembangan, cobalah contoh di
`localhost:5173/dev-apps/hello-iframe/manifest.json`.

Untuk saat ini manifes yang terpasang disimpan di peramban ini, di balik antarmuka `InstalledAppStore`. Layanan katalog
platform kelak akan mengimplementasikan antarmuka itu, sehingga pemasangan menjadi milik bersama, ditinjau, dan diaudit
tanpa mengubah shell. Jika Anda mengubah `dev-apps/hello-iframe/index.html`, perbarui `integrity` di manifesnya
(`openssl dgst -sha256 -binary index.html | base64`).
