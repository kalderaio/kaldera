<!-- Translated from ../../architecture/overview.md version d0dca61723eb -->

# Layanan dan aliran data

Kaldera adalah platform pemantauan untuk observatorium gunung api. Stasiun dan gateway mengirim telemetri, bentuk
gelombang, dan berkas ke platform; layanan Go di `platform/` menyimpan, menyajikan, dan memeriksanya; aplikasi di
`services/` (sebagian besar Python) menganalisisnya; dan konsol di `console/` adalah tempat orang memakai semuanya. Setiap
observatorium menjalankan instalasinya sendiri (sebuah wilayah), dan wilayah-wilayah itu berfederasi
([federation.md](federation.md)).

Model di balik sumber daya dijelaskan di [platform-model.md](platform-model.md), cara menelusuri gangguan sampai ke sebuah
lapisan di [fault-isolation.md](fault-isolation.md), dan siapa yang boleh melakukan apa di [auth.md](auth.md). API setiap
layanan ada di halaman API pada aplikasi Pengembang, yang dibangun dari `contracts/openapi/`.

## Layanan

| Layanan | Port (lokal) | Fungsi |
|---|---|---|
| `ingest` | 8081 | Menerima batch telemetri, rekaman bentuk gelombang, dan berkas segmen dari stasiun dan gateway. |
| `registry` | 8082 | Tempat, instrumen, aset, tautan, log pekerjaan, dan lampiran. |
| `device` | 8084 | Keadaan stasiun yang diinginkan dan heartbeat. |
| `dataapi` | 8085 | Membaca pengamatan dan berkas segmen (GNSS, gambar diam dan klip kamera). |
| `projector` | 8086 | Menulis topik Kafka ke ClickHouse. |
| `wavearchive` | 8087 | Arsip miniSEED. |
| `fdsnws` | 8088 | Layanan web FDSN (dataselect, station). |
| `seedlink` | 18000, 8089 | SeedLink, dan umpan bentuk gelombang langsung untuk konsol. |
| `iam` | 8091 | Pengguna, grup, binding peran, token, audit. |
| `health` | 8095 | Gangguan per lapisan, aliran peristiwa, penyimpanan. |
| `live` | 8096 | Umpan kamera langsung; dengan MediaMTX (WebRTC 8889, API 9997). |
| `federate` | 8097 | Federasi metadata dan salinan arsip antarwilayah. |
| `qc` | 8098 | Kendali mutu aliran dan kondisi kesehatan (state of health). |
| `events` | 8099 | Katalog peristiwa, peringatan, dan penilaian. |
| `fleet` | 8100 | Rilis agen stasiun dan peluncurannya secara bertahap. |
| `logs` | 8103 | Membaca log dari Loki untuk konsol (`logs.lines.read`); stasiun mengirimkan baris log-nya ke layanan ini. |
| `planner` | 8112 | Rencana kerja: tugas, rencana survei beserta halamannya, pemeliharaan tempat dan peralatan di registri ([planner.md](../duty/planner.md)). `planner seed` menulis rencana untuk demo. |
| `broadcast` | 8114 | Kontak, templat, dan siaran yang dikirim melalui email, WhatsApp, SMS, dan Telegram; semua kanal disimulasikan di demo ([broadcast.md](../duty/broadcast.md)). `broadcast seed` menulis kontak dan pesan untuk demo. |
| `twin` | 8115 | Kembaran digital: kondisi setiap node dari waktu ke waktu, dependensi, dampak, dan prakiraan ([twin.md](../analysis/twin.md)). |
| `aviation` | 8117 | Pemberitahuan observatorium gunung api untuk penerbangan (VONA): penyusunan, aturan dua orang, pengiriman melalui Broadcast dan stub AFTN, pemberitahuan dibekukan setelah dikirim ([aviation.md](../duty/aviation.md)). `aviation seed` menulis contoh pemberitahuan. |
| `access` | 8108 | Akses jarak jauh: sertifikat SSH berumur pendek untuk server dan sesi ke stasiun ([server-access.md](../operations/server-access.md)). |
| `lahar` | 8116 | Sungai, alat ukur, detektor aliran, dan peringatan lahar ([lahar.md](../measurements/lahar.md)). |
| `obslog` | 8118 | Log pengamatan, giliran jaga, dan laporan berkala ([obslog.md](../duty/obslog.md)). |
| `alarms` | 8119 | Papan alarm, perutean, jadwal piket, dan eskalasi ([alarms.md](../duty/alarms.md)). |
| `gas` | 8120 | Geokimia gas: DOAS, MultiGAS, sampel, dan alarm gas ([gas.md](../measurements/gas.md)). |
| `assistant` | 8128 | Asisten AI: percakapan pribadi yang dijawab penyedia model (nonaktif secara bawaan) melalui rute baca platform, dengan token yang didelegasikan orang tersebut; mengalirkan giliran percakapan sebagai server-sent events, menghitung pemakaian terhadap batas harian per orang dan per lokasi, dan menyimpan percakapan selama masa simpan yang ditetapkan di pengaturan. |
| `backup` | | Penyalinan bucket, ClickHouse, dan OpenBao ke penyimpanan objek kedua melalui baris perintah, beserta pemulihannya ([backups.md](../operations/backups.md)). |
| `inventory` | | Impor melalui baris perintah (SeisComP, StationXML, dengan perbandingan dry-run) ke inventaris aliran di registri, dan ekspornya. |

Aplikasi di `services/` ditulis dengan Python: rantai seismik (detektor, pemilih fase ML, penentu lokasi di 8102,
magnitudo, pengklasifikasi, RSAM, spektral; lihat [seismic.md](../seismology/seismic.md)), deformasi (8113, GNSS dengan PRIDE
PPP-AR, tilt, EDM; [deformation.md](../measurements/deformation.md)), similarity (8121), ASL (8122), prakiraan (8124), termal
(8125), infrasonik (8126), dan momenttensor (8127). `services/_template/` menjadi titik awal aplikasi baru. Masing-masing
memiliki panduan di bawah [platform/](../seismology/seismic.md).

Setiap layanan Go dibangun di atas `platform/internal/server`, yang memberikan perilaku yang sama:

- `/healthz` menunjukkan liveness dan tidak pernah memeriksa dependensi, sehingga gangguan basis data membuat replika tidak
  siap, bukan menjalankan ulang semuanya; `/readyz` menjalankan pemeriksaan dependensi layanan dan berubah menjadi 503
  begitu proses penghentian dimulai.
- Batas waktu: header 5 s, baca, tulis, dan idle 2 menit, header hingga 64 kB.
- Setiap permintaan mendapat `X-Request-Id` (milik pemanggil jika nilainya wajar), panic menjadi 500 dan stack-nya dicatat
  di log, serta `LOG_FORMAT=json` dan `LOG_LEVEL` mengatur log.
- Dengan `KALDERA_ENV=production`, layanan menolak berjalan jika memakai kredensial pengembangan yang tersimpan di
  repositori (token dev, URL basis data, dan kata sandi).
- Isi permintaan boleh berupa gzip ([agent.md](../edge/agent.md)).

## Aliran data (model sasaran)

```
 equipment ─▶ edge agent ─────────────▶ front door ─────▶ ingest ─▶ Kafka ─┬▶ ClickHouse (hot)
   (driver)   buffer, policy,            (NATS, region,       validate,    ├▶ waveform ring / SeedLink
              local detectors            outside office)      dedupe        ├▶ Iceberg on Ceph (archive)
                                                                            ├▶ pipelines (Flink, Argo)
                                                                            └▶ subscriptions
 satellites, partner agencies ─▶ catalog harvest (STAC, FDSNWS) ─▶ archive + datasets
```

- Kunci transport tetap `(stream uid, seq)`. Saat ini kuncinya `(station_id, channel_id, seq)`. Kunci baru dipetakan 1:1
  ke kunci lama, sehingga telemetri tetap exactly-once: ingest baru menjawab 200 setelah setiap item ada di Kafka dengan
  acks=all (atau masuk dead-letter beserta alasannya), projector baru meng-commit offset setelah ClickHouse menerima
  barisnya, dan `observations` (sebuah ReplacingMergeTree pada `(station_id, channel_id, seq)`) menggabungkan bacaan yang
  dikirim ulang menjadi satu baris. `make e2e` memeriksa hal ini melalui gangguan, `kill -9`, dan crash di antara unggahan
  dan konfirmasi.
- Ingest tidak memanggil registry untuk setiap cuplikan. Ingest menyimpan tabel aliran di cache dan menolak aliran yang
  tidak dikenal ke topik dead-letter, seperti yang dilakukannya sekarang.
- Sumber eksternal (Sentinel-1, NISAR, SO₂ TROPOMI, layanan titik panas termal, node FDSN mitra) masuk melalui layanan
  **catalog** sebagai item Dataset hasil pengambilan. Setiap item mencatat sumber dan lisensinya. Satelit muncul sebagai
  Platform tanpa Site.
