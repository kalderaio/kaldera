<!-- Translated from ../README.md version 19fa8b8eb90e -->

# Dokumentasi pengembang Kaldera

[English](../README.md) · Bahasa Indonesia

Kaldera adalah platform pemantauan untuk observatorium gunung api. Stasiun dan gateway mengirim bentuk gelombang seismik,
telemetri, dan berkas; layanan platform menyimpan, memeriksa, dan menyajikannya; aplikasi menganalisisnya; dan konsol web
adalah tempat orang bekerja dengan semuanya. Setiap observatorium menjalankan instalasinya sendiri, dan instalasi-instalasi
itu dapat saling terhubung.

Panduan ini adalah rujukan utama bagi pengembang. Aplikasi Pengembang di konsol menampilkannya menurut bagian di bawah ini,
di samping referensi API, model otorisasi, dan SDK. Versi bahasa Inggris adalah versi acuan.

Mulailah dari [Menjalankan platform secara lokal](getting-started/running.md), lalu
[Layanan dan aliran data](architecture/overview.md).

## Memulai

| Panduan | Isi |
|---|---|
| [running.md](getting-started/running.md) | Kebutuhan, demo, menjalankan layanan secara manual, otorisasi secara lokal. |
| [repository.md](getting-started/repository.md) | Letak setiap bagian di dalam repositori. |
| [testing.md](getting-started/testing.md) | Target `make`, pengujian unit, pengujian basis data, dan rangkaian pengujian ujung ke ujung. |

## Arsitektur

| Panduan | Isi |
|---|---|
| [overview.md](architecture/overview.md) | Setiap layanan dan port-nya, hal yang sama di semua layanan Go, dan cara data mengalir. |
| [platform-model.md](architecture/platform-model.md) | Model platform: lapisan, bidang, amplop sumber daya, sumber daya inti, dan standar. |
| [fault-isolation.md](architecture/fault-isolation.md) | Cara menelusuri gangguan ke sebuah lapisan, dan tim yang bertanggung jawab atas setiap lapisan. |
| [auth.md](architecture/auth.md) | Principal, token Ed25519, sertifikat perangkat, peran dan izin OpenFGA, akses aplikasi. |
| [settings.md](architecture/settings.md) | Pengaturan yang disimpan di basis data: dokumen pengaturan, penyetelan per gunung api, pengaturan platform. |
| [federation.md](architecture/federation.md) | Wilayah, observatorium, dan apa yang dipertukarkan di antaranya; bekerja saat koneksi terputus. |

## Seismologi

| Panduan | Isi |
|---|---|
| [seismic.md](seismology/seismic.md) | Rantai seismik: penerimaan, deteksi, pemilihan fase, lokasi, magnitudo, klasifikasi, katalog, peringatan. |
| [similarity.md](seismology/similarity.md) | Keluarga multiplet dan pencocokan templat. |
| [asl.md](seismology/asl.md) | Penentuan lokasi sumber dari amplitudo dan perpindahan tereduksi. |
| [noise-qc.md](seismology/noise-qc.md) | Kendali mutu aliran, kondisi stasiun, dan derau (PPSD). |
| [validation.md](seismology/validation.md) | Apa yang dibandingkan dengan ObsPy, seberapa dekat hasilnya, dan perbedaan yang diketahui. |
| [standards-exchange.md](seismology/standards-exchange.md) | SeedLink, layanan web FDSN, StationXML, dan QuakeML dengan SeisComP dan ObsPy. |

## Pengukuran lain

| Panduan | Isi |
|---|---|
| [deformation.md](measurements/deformation.md) | Pengolahan GNSS harian dengan PRIDE PPP-AR, produk turunan, dan model. |
| [gas.md](measurements/gas.md) | Fluks SO2 dari DOAS, rasio MultiGAS, kampanye fumarol, dan alarm gas. |
| [thermal.md](measurements/thermal.md) | Kamera termal, titik panas satelit, dan impor InSAR. |
| [infrasound.md](measurements/infrasound.md) | Larik infrasonik, letusan, dan pelacakan kubah lava dari kamera. |
| [cameras.md](measurements/cameras.md) | Foto dan klip kamera sebagai aliran segmen, serta video langsung melalui relay. |
| [lahar.md](measurements/lahar.md) | Sungai, alat ukur, detektor aliran, dan peringatan lahar. |

## Tugas jaga dan peringatan

| Panduan | Isi |
|---|---|
| [eruption.md](duty/eruption.md) | Halaman erupsi: menyatakan erupsi, yang perlu ditangani, dan apa yang terjadi. |
| [alarms.md](duty/alarms.md) | Papan alarm, penerusan, jadwal piket, dan eskalasi. |
| [obslog.md](duty/obslog.md) | Log pengamatan, giliran jaga, dan laporan berkala. |
| [planner.md](duty/planner.md) | Tugas, rencana survei, dan pemeliharaan. |
| [broadcast.md](duty/broadcast.md) | Kontak, templat, aturan dua orang, dan pengiriman. |
| [aviation.md](duty/aviation.md) | Notifikasi VONA: penomoran, aturan dua orang, pengiriman. |

## Prakiraan dan analisis

| Panduan | Isi |
|---|---|
| [forecast.md](analysis/forecast.md) | Prakiraan keruntuhan (FFM) dan perubahan kecepatan seismik (dv/v). |
| [correlate.md](analysis/correlate.md) | Beberapa pengukuran pada satu sumbu waktu: hubungan, papan, dan templat. |
| [twin.md](analysis/twin.md) | Kembaran digital: kondisi, ketergantungan, dampak, dan prakiraan. |
| [notebooks.md](analysis/notebooks.md) | Satu JupyterLab untuk setiap peneliti. |
| [assistant.md](analysis/assistant.md) | Asisten AI: aturan data, penyedia per lokasi, batas, biaya, izin, dan evaluasi. |

## Konsol

| Panduan | Isi |
|---|---|
| [overview.md](console/overview.md) | Kerangka konsol, paket, aplikasi, pengujian. |
| [build-an-app.md](console/build-an-app.md) | Membangun aplikasi bawaan atau pihak ketiga, dan izin yang dideklarasikannya. |
| [design.md](console/design.md) | Aturan desain: visual lebih dahulu, pemakaian layar yang baik, Inggris dan Indonesia, minimum 12 px, aksesibilitas. |

## Edge

| Panduan | Isi |
|---|---|
| [agent.md](edge/agent.md) | Agen stasiun: cara berkomunikasi dengan platform, driver, pembangunan, log. |
| [gateway.md](edge/gateway.md) | Gateway akuisisi: sumber Scream! dan SeedLink 3.1, konfigurasi, celah data, kesehatan. |
| [sdk.md](edge/sdk.md) | Program di stasiun dengan SDK edge (Go, Rust, Python). |
| [fleet.md](edge/fleet.md) | Pembaruan agen dan program yang bertanda tangan, diluncurkan bertahap. |
| [station-access.md](edge/station-access.md) | Akses jarak jauh berbatas waktu ke stasiun melalui agen. |

## Operasi

| Panduan | Isi |
|---|---|
| [deployment.md](operations/deployment.md) | Memasang kluster kantor: operator, gelombang sinkronisasi, Kafka, data lokasi, OpenStack. |
| [releases.md](operations/releases.md) | Versi, isi sebuah rilis, penandatanganan, pemasangan tanpa internet, pemutakhiran, dan pengembalian. |
| [secrets.md](operations/secrets.md) | OpenBao dan External Secrets, OpenFGA di kluster, kunci penandatangan token. |
| [backups.md](operations/backups.md) | Apa yang dicadangkan, di mana, dan apa yang tidak. |
| [errors.md](operations/errors.md) | Setiap kode galat: mengapa terjadi dan apa yang harus dilakukan. |
| [monitoring.md](operations/monitoring.md) | Layanan kesehatan, probe, insiden, dan log. |
| [watchdog.md](operations/watchdog.md) | Program kecil di mesin lain yang memberi tahu orang ketika Kaldera sendiri diam. |
| [storage-and-scaling.md](operations/storage-and-scaling.md) | Apa yang terus bertambah dan cara menyediakan ruang; apa yang dapat diperbanyak dan apa yang dipilih satu. |
| [server-access.md](operations/server-access.md) | SSH ke server melalui jaringan privat dengan sertifikat berumur pendek. |
| [site-data.md](operations/site-data.md) | Mengekspor, meninjau, dan mengimpor data induk observatorium sebagai bundel berkas YAML. |

Buku pedoman operasi (membangun kluster kantor, latihan penerimaan) ada di Pusat bantuan konsol; sumbernya ada di
`console/packages/shell/src/help/runbooks/`.
