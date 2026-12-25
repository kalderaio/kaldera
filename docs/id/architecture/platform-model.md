<!-- Translated from ../../architecture/platform-model.md version 981b3d127dd4 -->

# Model platform: lapisan, sumber daya, dan standar

Dokumen ini mendefinisikan kaldera dari prinsip dasar sebagai platform cloud untuk pemantauan gunung api. Strukturnya
mengikuti OpenStack, AWS, dan Google Cloud: hierarki sumber daya, model sumber daya yang seragam, bidang kendali (control
plane) yang terpisah dari bidang data (data plane), dan katalog layanan. Isinya mengikuti standar komunitas seismologi,
geodesi, dan observatorium gunung api.

Bacalah dengan urutan berikut: bagian 1 (gagasan inti), bagian 3 (lapisan), bagian 4 (metamodel), lalu bagian 5 (sumber
daya). Bagian 6 membahas interoperabilitas, dan bagian 7 mendaftar apa yang sudah terbukti dan apa yang masih berupa
penelitian. Identitas dibahas di [auth.md](auth.md), dan cara setiap lokasi tetap bekerja saat terputus di
[federation.md](federation.md).

## 1. Gagasan inti

Cloud publik mengubah server, disk, dan switch fisik menjadi sumber daya virtual: instance, volume, jaringan. Pengguna
meminta instance dengan 4 CPU. Pengguna tidak pernah memilih rak. Platform menempatkan instance itu, menjaganya tetap
berjalan, mengukur pemakaiannya, dan memindahkannya saat perangkat keras rusak.

Kaldera melakukan hal yang sama untuk infrastruktur pemantauan:

| Cloud | kaldera |
|---|---|
| Host fisik, disk, NIC | Peralatan lapangan: seismometer, digitizer, penerima GNSS, tiltmeter, sensor gas, kamera, radio, baterai, panel surya, komputer edge |
| Rak, pusat data | Platform (boks stasiun, lubang bor, tiang, kabel serat optik) di sebuah Site |
| Instance, volume (sumber daya virtual yang dipakai pengguna) | **Stream**: pengukuran logis yang memiliki nama, misalnya kecepatan tanah vertikal di STN01, 100 Hz |
| Tipe instance / flavor | Profil pengindraan: laju cuplik, pita, gain, presisi |
| Scheduler dan Placement | Pemeriksaan kapasitas pada sebuah platform: anggaran daya, bandwidth uplink, kanal ADC, penyimpanan |
| VPC, subnet, rute | Jaringan telemetri: tautan radio, seluler, satelit, dan serat optik, repeater, gateway |
| Machine image, komponen Greengrass | Rilis agen, driver, model detektor edge |
| Object storage, tingkatan arsip | Arsip bentuk gelombang, telemetri, media, dan raster dengan kebijakan masa simpan |
| Layanan terkelola (Lambda, SageMaker) | Pipeline, layanan penelitian, model ML, proses prakiraan |
| SaaS vertikal di atasnya | Vulkanologi: katalog peristiwa, penilaian aktivitas, tingkat aktivitas, pemberitahuan (VONA, CAP), prakiraan |

**Garis virtualisasinya adalah Stream.** Seorang peneliti atau analis meminta "tilt di lereng utara Volcano 1, 1 cuplikan
per detik". Mereka tidak pernah menyebut nomor seri. Saat teknisi mengganti tiltmeter yang rusak, Stream mempertahankan
nama, riwayat, dan pelanggannya. Hanya epoch-nya yang berubah: peralatan mana, kalibrasi mana, respons mana. FDSN
StationXML sudah bekerja seperti ini dengan epoch kanal. kaldera menjadikannya aturan penataan untuk seluruh platform.

Tiga perbedaan dari cloud publik membentuk sisa rancangan ini:

1. **Kapasitas fisik itu lambat.** Cloud menambah server dalam hitungan menit. Stasiun gunung api memerlukan tim lapangan,
   izin, cuaca yang memungkinkan, dan kadang-kadang helikopter. Penyediaan kapasitas fisik adalah **perintah kerja (work
   order)** yang dilaksanakan oleh orang. Platform merencanakan dan mencatatnya. Platform tidak dapat merekonsiliasinya.
2. **Fakta dan maksud adalah dua hal yang berbeda.** Konfigurasi perangkat lunak adalah keadaan yang diinginkan, dan
   controller dapat merekonsiliasinya. Seismometer yang dipasang di lubang bor pada 3 Maret adalah fakta, dan tidak ada
   controller yang dapat membatalkannya. Model ini memisahkan keduanya (bagian 4.2).
3. **Platform harus tetap bekerja saat terputus.** Erupsi adalah saat tautan putus, listrik padam, dan lokasi pusat mungkin
   tidak dapat dijangkau. Setiap observatorium berjalan sebagai sel yang mandiri, dan setiap stasiun berjalan secara otonom
   dari keadaan yang diinginkan yang terakhir diketahuinya
   ([federation.md](federation.md#otonomi-edge-dan-sel)).

## 2. Prinsip rancangan

Prinsip-prinsip ini berasal dari praktik cloud. Masing-masing disebutkan sumbernya.

| # | Prinsip | Sumber |
|---|---|---|
| P1 | Setiap objek adalah **sumber daya** dengan satu amplop, satu skema penamaan, dan metode standar yang sama. | Kubernetes Resource Model (KRM); Google AIP-121, AIP-122 |
| P2 | Sumber daya membentuk satu **hierarki pewadahan (containment)**. Kepemilikan, kebijakan, dan kuota diwariskan ke bawah. | Hierarki sumber daya Google Cloud; AWS Organizations; domain dan project OpenStack Keystone |
| P3 | Sumber daya yang dideklarasikan memiliki **spec dan status**. Controller merekonsiliasi status menuju spec dan melaporkan kondisi. | Konvensi API Kubernetes; AWS IoT device shadow |
| P4 | **Bidang kendali dan bidang data terpisah.** Bidang data tetap berjalan saat bidang kendali mati. | Stabilitas statis AWS (Amazon Builders' Library) |
| P5 | **Sel**: setiap wilayah observatorium adalah salinan platform yang lengkap dan mandiri. Kegagalan tidak keluar dari selnya. | Arsitektur berbasis sel AWS; OpenStack Nova cells v2 |
| P6 | **Otonomi edge**: stasiun bertindak berdasarkan keadaan yang diinginkan di cache dan kebijakan lokal, tanpa tautan ke cloud. | AWS Greengrass dan Outposts; KubeEdge |
| P7 | **Kapasitas dimodelkan**: penyedia memiliki inventaris dan trait, dan consumer memegang alokasi. | OpenStack Placement |
| P8 | **Riwayat fisik bersifat bitemporal dan hanya dapat ditambah (append-only).** Kami mencatat kapan suatu fakta benar dan kapan kami mengetahuinya. | Tabel temporal SQL:2011; epoch StationXML; GeoNet delta |
| P9 | **Asal-usul (provenance) adalah graf kelas satu.** Setiap pemberitahuan dapat ditelusuri kembali ke cuplikan mentah dan peralatan yang menghasilkannya. | W3C PROV-O; OpenLineage |
| P10 | **Standar adalah proyeksi.** StationXML, SensorThings, QuakeML, STAC, dan VONA dihasilkan dari satu model itu, dan tidak pernah disimpan sebagai sumber kebenaran terpisah. | Praktik FDSN, OGC, ICAO |
| P11 | **Otorisasi mengikuti relasi** dalam hierarki, bukan daftar kode stasiun. | Google Zanzibar; OpenFGA |
| P12 | **Setiap perubahan adalah peristiwa** dengan amplop standar, dan jejak audit dibangun dari peristiwa-peristiwa itu. | CloudEvents 1.0; AWS CloudTrail; GCP Cloud Audit Logs |

## 3. Lapisan arsitektur

```
 L7  Experience      Console · Field app (offline) · Public portal · CLI · SDKs (Go, Python, R, TS) · API gateway
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L6  Volcanology     volcanoes · eventcatalog · observations · assessment · notices · forecasting
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L5  Compute         workflows · services (ResearchService) · models (ML registry) · deployments (cloud + edge)
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L4  Data            streams · ingest · archive · query · catalog · quality · lineage · subscriptions
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L3  Field infra     inventory · field (sites, platforms, installations) · placement · telemetry-net · fleet
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L2  Foundation      iam · resourcemanager · authz · audit · eventbus · pki · quota
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L1  Substrate       Kubernetes (Cluster API) · Kafka · NATS JetStream · PostgreSQL · ClickHouse · Ceph · Iceberg
                     · Keycloak · OpenBao · OpenTelemetry · Argo   (adopted open-source software)
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
 L0  Physical        Field: equipment, platforms, sites, links, power.   Office: servers, storage, network, UPS.
```

Untuk operasi dan isolasi gangguan, L3 dibagi menjadi tiga lapisan dengan kontrak, sinyal kesehatan, dan penanggung jawab
yang terpisah: infrastruktur lapangan, konektivitas, dan akuisisi. Lihat [fault-isolation.md](fault-isolation.md).

Aturan untuk lapisan:

- Sebuah lapisan hanya memanggil lapisan di bawahnya, serta fondasi (L2) kapan saja. L6 tidak pernah berbicara langsung
  dengan `fleet`. L6 bertanya kepada `streams` atau `query`.
- L1 adalah perangkat lunak sumber terbuka yang diadopsi. Kami membangun L2 sampai L7. L2 membungkus L1 jika produknya
  sudah ada: `iam` membungkus Keycloak, `authz` membungkus OpenFGA, `pki` membungkus OpenBao.
- L3 adalah bagian yang tidak dimiliki vendor cloud mana pun. Bersama L6, inilah alasan utama platform ini ada.
- Setiap layanan di L2 sampai L6 memiliki sumber daya dan basis datanya sendiri. Tidak ada layanan yang membaca tabel milik
  layanan lain.

### 3.1 Bidang

Setiap layanan termasuk dalam satu bidang. Pembagian ini menentukan apa yang boleh gagal bersamaan.

| Bidang | Layanan | Harus bertahan dari |
|---|---|---|
| **Bidang data** | ingest, archive, query, subscriptions, agen edge | Hilangnya semua layanan bidang kendali. Bidang ini memakai metadata dari cache dan token yang diverifikasi secara lokal. |
| **Bidang kendali** | resourcemanager, inventory, field, placement, telemetry-net, fleet, streams, catalog, workflows, models | Hilangnya bidang global. Setiap sel mandiri. |
| **Bidang keputusan** | eventcatalog, assessment, notices, forecasting | Hilangnya bidang global dan tautan eksternal. Pemberitahuan dapat diterbitkan dari dalam sel yang terputus. |
| **Bidang global** | federasi identitas, katalog referensi, federasi katalog dan kueri lintas sel | Tidak ada yang bergantung padanya secara waktu nyata. |

Bidang data sudah mengikuti aturan ini sekarang. Ingest dan dataapi memverifikasi token bertanda tangan secara lokal.

Wilayah, zona, dan sel dijelaskan di [federation.md](federation.md).

## 4. Metamodel

Bagian ini mendefinisikan kesamaan yang dimiliki setiap sumber daya. Bagian 5 dan seterusnya hanya mendaftar bidang milik
setiap sumber daya itu sendiri.

### 4.1 Amplop sumber daya

Setiap sumber daya memakai amplop KRM dengan penamaan AIP:

```yaml
apiVersion: field.openkaldera.org/v1          # <service>.openkaldera.org/<version>
kind: Platform
metadata:
  name: projects/volcano1/locations/id-obs1/platforms/stn01   # nama relatif lengkap (AIP-122), unik, tidak dapat diubah
  uid: 0193a6f2-6c1e-7b4e-9a51-2f0c3d8e7a10                # UUIDv7, tidak pernah dipakai ulang
  displayName: Crater rim station enclosure
  labels: { volcano: "999999", flank: north, power: solar }  # untuk pemilihan; bukan untuk otorisasi
  annotations: { openkaldera.org/notes: "rebuilt after 2023 PDC" }
  classification: restricted          # public | internal | restricted (lihat auth.md)
  externalIds:                        # pengenal dari sistem lain; dicari melalui :lookup
    wovodat: "ST-1182"
  etag: "W/\"17\""                    # konkurensi optimistis (AIP-154)
  generation: 17                      # bertambah saat spec berubah
  createTime: 2026-11-27T02:10:00Z
  updateTime: 2026-11-27T02:10:00Z
  deleteTime: null                    # penghapusan lunak (AIP-164); dihapus permanen setelah masa simpan
spec:   {}                            # yang dideklarasikan seseorang
status:                               # yang diamati platform
  observedGeneration: 17
  conditions:
    - type: Connected
      status: "True"
      reason: HeartbeatReceived
      lastTransitionTime: 2026-11-27T02:09:41Z
```

Metode standar untuk setiap sumber daya: `Get`, `List` (dengan filter, AIP-160, dan paginasi), `Create`, `Update` (dengan
field mask), `Delete`. Metode khusus memakai titik dua, misalnya `:install`, `:transition`, `:issue`. Pekerjaan yang lambat
mengembalikan `Operation` yang berjalan lama (AIP-151). Sumber daya yang sama dapat dibaca dan ditulis melalui REST
(OpenAPI) atau gRPC (Protobuf). Keduanya dibangkitkan dari definisi di `contracts/`.

### 4.2 Empat jenis sumber daya

Inilah pembedaan utama yang tidak diperlukan model cloud, tetapi diperlukan platform pemantauan.

| Jenis | Arti | Cara berubahnya | Contoh |
|---|---|---|---|
| **Referensi (Reference)** | Katalog terkurasi yang dipakai bersama oleh semua orang. | Diedit oleh kurator; berversi. | Volcano (GVP), EquipmentModel, ObservedProperty, AlertScheme, Unit |
| **Dideklarasikan (Declared)** | Maksud. Memiliki `spec` dan `status`. Controller merekonsiliasinya. | `spec` diperbarui; controller menuju keadaan itu. | Stream, AgentConfig, Rollout, Pipeline, ResearchService, Subscription, RetentionPolicy, WorkOrder |
| **Dicatat (Recorded)** | Fakta tentang dunia. Bitemporal dan hanya dapat ditambah. | Tidak pernah diperbarui. Koreksi adalah catatan baru yang menggantikan (`supersedes`) catatan lama. | Installation, Connection, Calibration, Visit, ManualObservation, Assessment, Notice (setelah diterbitkan), Custody |
| **Diturunkan (Derived)** | Dihitung dari yang lain. Hanya-baca, dan dapat dibangun ulang kapan saja. | Dihitung ulang oleh platform. | StreamEpoch, Response instrumen, Route, QualityMetric, status sebuah Platform, dokumen StationXML |

Beberapa sumber daya merupakan campuran. Platform dideklarasikan (kapasitas nominal dan keadaan yang dimaksudkan). Riwayat
penempatannya dicatat, dan kesehatannya diturunkan. Aturan ini berlaku per bidang, dan referensi API menandai setiap bidang
dengan jenisnya.

### 4.3 Waktu: waktu berlaku dan waktu pencatatan

Setiap sumber daya yang dicatat membawa dua sumbu waktu:

```yaml
validTime:  { start: 2025-03-03T05:00:00Z, end: null }   # kapan hal ini benar di dunia nyata
recordTime: { start: 2025-03-05T09:12:00Z }               # kapan platform mengetahuinya (diisi oleh server)
supersedes: projects/volcano1/locations/id-obs1/installations/0192...   # opsional: catatan yang dikoreksi oleh catatan ini
```

Dengan demikian dua pertanyaan yang berbeda terjawab dengan benar:

- "Peralatan apa yang menghasilkan cuplikan ini pada 3 Maret?" memakai waktu berlaku.
- "Apa isi berkas respons yang dipakai ahli gunung api yang bertugas saat menerbitkan pemberitahuan pada 4 Maret?" memakai
  waktu pencatatan. Itu adalah respons sebelum koreksi kalibrasi yang dicatat pada 5 Maret.

Pertanyaan kedua penting untuk audit setelah keputusan mengenai bahaya. StationXML hanya memiliki waktu berlaku (epoch).
Pemrosesan ulang dengan metadata yang sudah dikoreksi menghasilkan versi produk baru yang menunjuk ke snapshot metadata yang
dipakainya.

### 4.4 Nama dan pengenal

Setiap sumber daya memiliki tiga pengenal, masing-masing untuk pembaca yang berbeda:

| Pengenal | Untuk | Aturan |
|---|---|---|
| `uid` | Mesin, join, kunci peristiwa | UUIDv7. Tidak pernah berubah, tidak pernah dipakai ulang. |
| `name` | Orang dan API | Path hierarkis (AIP-122). ID segmen memakai huruf kecil `[a-z0-9-]`, hingga 63 karakter. Tidak dapat diubah selama sumber daya itu ada. |
| `externalIds` | Sistem lain | FDSN Source Identifier, nomor gunung api GVP, label aset, nomor seri, ID WOVOdat, kode gunung api ICAO. Dicari melalui `:lookup?scheme=fdsn&value=...`. |

Nama sumber daya lengkap menambahkan layanannya, untuk dipakai lintas layanan dan dalam catatan audit:

```
//field.openkaldera.org/projects/volcano1/locations/id-obs1/platforms/stn01
```

Kode FDSN pendek dan memakai huruf kapital. ID sumber daya adalah bentuk huruf kecilnya, dan kode FDSN yang persis disimpan
sebagai pengenal eksternal. FDSN Source Identifier (SID) sebuah aliran, misalnya `FDSN:XX_STN01_00_H_H_Z`, diturunkan dari
nama jaringan, stasiun, dan alirannya. SID tidak diketik.

Penggantian nama hanya mengubah `displayName`. Kode yang berubah (misalnya kode stasiun FDSN baru) adalah sumber daya baru,
yang ditautkan ke sumber daya lama dengan referensi `replaces`.

### 4.5 Relasi

Ada tiga jenis relasi, dengan aturan yang berbeda:

1. **Pewadahan (containment)** (`parent` dalam nama). Tepat satu induk. Relasi ini menentukan nama, pemilik, pewarisan
   kebijakan, dan penghapusan berjenjang.
2. **Referensi** (bidang bertipe yang memuat nama sumber daya lain, misalnya `spec.equipmentModel`). Diperiksa saat ditulis.
   Penghapusan ditolak selama masih ada referensi aktif, kecuali referensi itu ditandai lemah.
3. **Pengikatan temporal** (sumber daya yang dicatat dengan interval waktu berlaku, misalnya sebuah Installation). Dipakai
   untuk setiap hubungan fisik yang berubah seiring waktu: peralatan di sebuah posisi, platform di sebuah lokasi, sensor
   yang tersambung ke digitizer, stasiun yang dipublikasikan dalam sebuah jaringan.

### 4.6 Peristiwa

Setiap pembuatan, pembaruan, transisi, dan penghapusan memancarkan sebuah CloudEvent:

```json
{
  "specversion": "1.0",
  "type": "org.openkaldera.field.v1.installation.recorded",
  "source": "//field.openkaldera.org/projects/volcano1/locations/id-obs1",
  "subject": "installations/0193a6f2-...",
  "id": "0193a6f3-...",
  "time": "2026-11-27T02:10:00Z",
  "kalderaactor": "//iam.openkaldera.org/users/ani.w",
  "dataschema": "https://schemas.openkaldera.org/field/v1/installation.json",
  "data": { }
}
```

Layanan audit membangun jejak audit dari peristiwa-peristiwa ini. Controller dan proyeksi berlangganan kepadanya. Di dalam
sebuah wilayah, peristiwa dikirim melalui Kafka. Stasiun menjangkau platform melalui HTTPS ([agent.md](../edge/agent.md)).

## 5. Sumber daya inti

Nama-nama di bawah ini relatif terhadap `projects/{project}/locations/{region}/` kecuali yang diawali `/`.
"Jenis" adalah jenis dari bagian 4.2: Ref, Decl, Rec, atau Der.

### 5.1 Fondasi (L2): tenancy dan identitas

```
/organizations/{org}                      an agency or institution (a national volcano agency, a university, a partner observatory)
  /folders/{folder}                       optional grouping (by region of the country, by programme)
    /projects/{project}                   the unit of ownership, policy, quota and accounting
/locations/{region}                       a region (cell); zones are listed under it
```

| Sumber daya | Jenis | Kegunaan | Padanan di cloud |
|---|---|---|---|
| Organization | Decl | Puncak hierarki. Memuat kebijakan seluruh organisasi, lisensi data, dan federasi identitas. | GCP Organization; root AWS Organizations; domain Keystone |
| Folder | Decl | Pengelompokan project yang opsional. | GCP Folder; AWS OU |
| Project | Decl | Memiliki sumber daya. Kebijakan, kuota, dan audit berlaku dalam cakupannya. Sebuah project bersifat *operasional* (memantau satu atau beberapa gunung api) atau *penelitian* (sebuah kampanye atau studi). | GCP Project; akun AWS; project Keystone |
| Location (Region, Zone) | Ref | Tempat sumber daya berjalan. | Region, AZ |
| User, Group | Decl | Orang. Difederasikan dari Keycloak (OIDC). | Pengguna dan grup IAM |
| ServiceAccount | Decl | Sebuah beban kerja: pipeline, layanan penelitian, sistem mitra. | Service account; peran IAM |
| DeviceIdentity | Decl | Identitas X.509 sebuah komputer edge, terikat pada catatan Equipment. Dapat disertai SPIFFE ID. | Sertifikat IoT thing |
| RoleBinding | Decl | Memberikan peran kepada principal pada sebuah sumber daya. Diwariskan ke bawah mengikuti pewadahan. | Binding kebijakan IAM |
| DataPolicy | Decl | Lisensi, embargo, sitasi (DOI), klasifikasi bawaan, dan aturan berbagi untuk aliran dan dataset. | Izin data Lake Formation; kebijakan Dataplex |
| Quota | Decl | Batas per project: penyimpanan, komputasi, aliran, anggaran uplink untuk data massal (bulk). | Kuota layanan |

### 5.2 Infrastruktur lapangan (L3): dunia fisik

Inilah IaaS untuk pengindraan. Bagian ini menjawab: peralatan apa yang ada, di mana letaknya, tersambung ke apa, dan apa
yang dapat ditampung setiap platform.

```
/equipmentModels/{model}                           Ref   manufacturer, model, kind, capabilities, nominal response
equipment/{assetTag}                               Decl  one serialized physical unit
  calibrations/{id}                                Rec   versioned calibration, valid-time
sites/{site}                                       Decl  a place on the ground (field site, facility, room, depot)
platforms/{platform}                               Decl  the host for equipment (enclosure, borehole, mast, fibre, satellite)
  positions/{position}                             Decl  a slot on the platform: offset, depth, orientation
installations/{id}                                 Rec   binds equipment→position, platform→site, over valid time
connections/{id}                                   Rec   equipment→equipment: signal, power, data, over valid time
visits/{id}                                        Rec   a field visit with its actions, photos and notes
workOrders/{id}                                    Decl  planned physical work: install, swap, service, recover
links/{id}                                         Decl  a telemetry link: radio, cellular, satellite, fibre
routes/{id}                                        Der   the computed path from a platform to its region's ingest
```

| Sumber daya | Kegunaan dan bidang utama | Padanan di cloud |
|---|---|---|
| **EquipmentModel** | `manufacturer`, `model`, `kind` (seismometer, digitizer, gnss-receiver, tiltmeter, gas-analyser, camera, radar, das-interrogator, radio, battery, solar, edge-computer, enclosure), `capabilities` (pita, laju cuplik, port), `powerDrawW`, `nominalResponse` (tautan ke Nominal Response Library, NRL). | Tipe perangkat keras; driver node Ironic |
| **Equipment** | `equipmentModel`, `serial`, `assetTag`, `firmware`, `ownership`. `status.lifecycle`: `ordered → available → deployed → in-repair → retired`, ditambah `lost` dan `destroyed` (dengan tautan ke peristiwa vulkanik yang menghancurkannya). | Node Ironic; catatan aset |
| **Calibration** | Respons atau sensitivitas hasil pengukuran untuk satu unit, dengan waktu berlaku, metode, dan sertifikat. Respons sebuah epoch aliran memakai kalibrasi terbaru yang berlaku pada waktu itu. | — |
| **Site** | Sebuah tempat: `geometry` (GeoJSON dalam WGS 84, titik atau poligon), `elevationM`, `kind` yang bersifat deskriptif (office, post, station, repeater, room, depot), `roles` yang menentukan fungsinya (operations-centre, data-centre, staffed-post, visual-observation, instrument-host, telemetry-hub, edge-compute, depot, shelter), site `parent` yang opsional (gedung → ruangan), relasi `monitors` ke gunung api, catatan akses, izin lahan, paparan bahaya. Observatorium sebagai lembaga adalah unit organisasi, bukan Site. | Pusat data, availability zone (secara fisik) |
| **Platform** | Benda yang menampung peralatan (`Platform` dalam SOSA): `kind` (vault, borehole, mast, enclosure, fibre-cable, vehicle, uas, satellite, ground-radar-mount), `capacity` (bagian 5.3), `traits`. Satelit adalah Platform tanpa Site, sehingga penginderaan jauh cocok dengan model yang sama. | Host hypervisor |
| **Position** | Sebuah slot pada platform: `offsetM` (timur, utara, atas dari titik asal platform), `depthM`, `azimuthDeg`, `dipDeg`. Biasanya dipetakan ke kode lokasi FDSN. | — |
| **Installation** | Pengikatan yang dicatat dengan waktu berlaku. `subject` (Equipment atau Platform), `target` (Position atau Site), `installedBy`, `visit`. Penyimpanan suku cadang adalah Installation ke sebuah Site depot. | Catatan penempatan instance ke host |
| **Connection** | Pengikatan yang dicatat dengan waktu berlaku antara dua peralatan: peralatan dan port asal (`from`), peralatan dan port tujuan (`to`), `kind` (signal, power, data). Menghasilkan rantai sinyal sensor → digitizer → komputer edge, dan rantai respons. | Port binding (Neutron) |
| **Visit** | Kunjungan lapangan: kru, jendela waktu, tindakan, foto (lampiran registri), ID klien luring untuk sinkronisasi idempoten. Tindakannya adalah Installation, Connection, dan Calibration yang dicatat selama kunjungan. | — |
| **WorkOrder** | Pekerjaan fisik yang dideklarasikan. `spec`: maksud (memasang kamera di `stn01`, mengganti baterai). `status`: dijadwalkan, sedang berjalan, selesai, dibatalkan, dengan Visit yang memenuhinya. Beginilah "penyediaan" bekerja ketika seseorang harus mendaki gunung api. | Permintaan penyediaan; deploy Ironic |
| **Link** | Sebuah jalur telemetri: `kind`, `endpoints` (dua platform, atau sebuah platform dan ingress wilayah), `capacityKbps`, `latencyMs`, `costClass` (satelit dikenai biaya sesuai pemakaian), `status` (up, degraded, down) dari probe. | Jaringan dan port Neutron; tautan VPC |
| **Route** | Jalur turunan dari platform ke ingest melalui repeater dan tautan. Dipakai untuk analisis akar masalah: saat sebuah repeater rusak, konsol menampilkan satu penyebab, bukan dua belas stasiun mati. | Tabel rute |

Setiap tempat yang dipakai observatorium adalah Site, sehingga satu model cocok untuk semua tata letak: kantor besar yang
menjadi pusat operasi, pusat data, dan host edge-compute dengan pos-pos di lereng, observatorium kecil yang satu-satunya
posnya mengerjakan semuanya, atau stasiun yang melapor langsung ke kantor wilayah. Tata letak baru berarti Site baru dengan
peran yang tepat, tanpa perubahan kode. Peran memiliki akibat: site `telemetry-hub` di jalur tautan sebuah stasiun adalah
hub yang menjadi tumpuan stasiun itu, sehingga layanan health melaporkan satu insiden di pos yang tidak mengirim data, bukan
satu alarm untuk setiap stasiun di belakangnya; `observed_from_site_id` pada pengamatan manual harus berupa site dengan peran
`visual-observation` atau `staffed-post`. Ruangan adalah Site anak dari gedungnya (`parent`), dengan denah lantai.

Di registri saat ini, tautan ditambahkan, diubah, dan dihapus dengan `POST /v1/links`, `PATCH /v1/links/{id}`, dan
`DELETE /v1/links/{id}`. Sebuah tautan menghubungkan dua tempat berbeda, yang keduanya bukan ruangan dan tidak dipensiunkan;
jenis yang sama di antara dua tempat yang sama ditolak, sehingga tautan kedua dengan jenis lain adalah jalur cadangan. Probe
yang opsional berbentuk host:port, dan `"probe": null` dalam sebuah patch menghapusnya. Menghapus tautan memerlukan alasan;
riwayatnya tetap ada di log perubahan.

Sebuah tempat dipensiunkan, bukan dihapus: `POST /v1/sites/{id}/retire` dengan alasan mengisi `retired_at` dan
`retired_reason`, memensiunkan ruangan-ruangannya, dan menghapus tautannya, tetapi mempertahankan instrumen, log, berkas,
survei, dan bacaannya. Permintaan ini ditolak selama masih ada peralatan di sana atau di ruangan-ruangannya yang terpasang
atau sedang diperbaiki. Tempat yang dipensiunkan tidak menerima tautan, ruangan, instrumen, atau peralatan baru, dan tidak
lagi muncul di peta dan daftar bawaan. `POST /v1/sites/{id}/restore` mengembalikannya beserta ruangan yang dipensiunkan
bersamanya, tetapi tanpa tautannya. `DELETE /v1/sites/{id}` hanya untuk tempat yang terdaftar karena keliru, yang tidak
memiliki catatan apa pun selain pembuatan dan pengeditannya.

**Log pekerjaan.** Log sebuah tempat memuat catatan pekerjaan (jenis `visit`, `maintenance`, `note`) di samping entri dari
sistem sendiri dalam log perubahan berantai hash yang sama; konsol menampilkannya sebagai Pemeliharaan & kunjungan dan
Riwayat. Catatan pekerjaan dapat menyebutkan `work_type` (inspeksi, perbaikan, penggantian, kalibrasi, pembersihan,
renovasi, pemasangan, lainnya), `concerns` (instrumen, ruangan, atau peralatan di tempat itu, diperiksa oleh registri),
`performed_at` (tidak di masa depan), dan `performed_by`, serta membawa berkas-berkasnya. Catatan tidak pernah diedit:
koreksi adalah catatan baru dengan `corrects` yang menyebut catatan lama, dan penarikan adalah entri berjenis `withdrawn`
yang ringkasannya berisi alasannya. Hanya kunjungan, pemeliharaan, dan catatan bebas yang dapat dikoreksi, pada objek yang
sama, satu kali; sebuah rantai berlanjut dari catatan terbarunya. Pekerjaan juga dapat dicatat pada sebuah aset. Catatan itu
menyimpan `site_id`, yaitu tempat aset berada saat itu, sehingga log sebuah tempat mencakup pekerjaan pada peralatan yang
pernah ada di sana, dan log sebuah aset mencakup catatan tempat yang menyebut aset itu.

### 5.3 Placement: kapasitas pada sebuah platform

Setiap Platform adalah **penyedia sumber daya (resource provider)** dalam pengertian OpenStack Placement.

```yaml
kind: Platform
spec:
  capacity:                          # nilai nominal yang dideklarasikan
    energyWhPerDay: 380              # dari perhitungan ukuran panel surya dan baterai
    uplinkKbps: 256                  # jumlah semua rute, yang termurah lebih dulu
    adcChannels: 6
    serialPorts: 2
    storageGB: 512
  traits: [GNSS_TIMING, SOLAR, LINK_RADIO, LINK_CELLULAR, HEATED_ENCLOSURE]
status:
  capacity:                          # hasil pengukuran: kesehatan baterai, mutu tautan, ruang disk kosong
    energyWhPerDay: 310
    uplinkKbps: 190
  allocations:                       # yang dipakai aliran dan agen yang dideklarasikan
    - consumer: networks/xx/stations/stn01/streams/00-hhz
      energyWhPerDay: 0              # sudah termasuk dalam daya digitizer
      uplinkKbps: 9.6
      adcChannels: 1
    - consumer: streams/cam-north-hd
      energyWhPerDay: 96
      uplinkKbps: 2000               # tidak dapat dipenuhi; lihat penerimaan di bawah
```

- **Penerimaan (admission).** Membuat atau mengubah Stream menjalankan pemeriksaan penempatan. Jika platform tidak dapat
  menampung aliran itu, API mengembalikan kekurangannya: "perlu 2.000 kbps, tersedia 190 kbps; perlu kamera; perlu 96
  Wh/hari, tersedia 40". API dapat membuat draf WorkOrder. Inilah scheduler cloud, yang diterapkan pada kotak bertenaga
  surya di gunung api.
- **Kelas prioritas.** Setiap aliran memiliki `priorityClass`: `critical` (seismik, tilt, kondisi kesehatan), `standard`
  (gas, cuaca, GNSS), `bulk` (video, DAS berlaju tinggi, gambar resolusi penuh). Cara kerjanya seperti PriorityClass di
  Kubernetes.
- **Kebijakan degradasi.** Saat kapasitas terukur turun (seminggu berawan, antena rusak), agen edge mengurangi beban dengan
  urutan prioritas terbalik. Agen lebih dulu membatasi laju aliran bulk, lalu mendesimasi aliran standard, dan
  mempertahankan aliran critical. Kebijakan ini dideklarasikan di cloud dan dijalankan di edge, dengan atau tanpa tautan.

### 5.4 Fleet (L3): perangkat lunak di edge

```
agents/{agent}                Decl+Der  the agent on one edge computer; spec = desired config, status = reported
agentConfigs/{id}             Decl      versioned config: drivers, stream mapping, buffer, degradation policy
releases/{id}                 Ref       a signed agent or OS image (TUF metadata), with SBOM
rollouts/{id}                 Decl      staged rollout of a release over rings, with automatic halt
commands/{id}                 Decl      a one-off job: reboot, resend a range, capture a clip
```

`spec` dan `status` sebuah Agent bekerja seperti AWS IoT device shadow: yang diinginkan dan yang dilaporkan, dengan versi.
Layanan device saat ini (`platform/cmd/device`) sudah melakukannya. Pembaruan agen dijelaskan di
[fleet.md](../edge/fleet.md).

### 5.5 Data (L4): sumber daya virtual yang dipakai pengguna

```
networks/{net}                                 Decl  FDSN network (code, operator, DOI, DataPolicy)
  stations/{sta}                               Decl  logical FDSN station: published code and identity
    streams/{loc}-{chan}                       Decl  logical stream, FDSN SID derived
      epochs/{n}                               Der   computed from installations, connections, calibrations
arrays/{id}                                    Decl  a group of streams with geometry: seismic array, DAS fibre
streams/{id}                                   Decl  streams that do not fit FDSN naming (video, SO₂ camera, radar)
/observedProperties/{id}                       Ref   what is measured (I-ADOPT decomposition, UCUM unit)
archives/{id}                                  Decl  a storage target with tier and class
retentionPolicies/{id}                         Decl  how long, which tier, what is regenerable
datasets/{id}                                  Decl  a product collection (STAC Collection)
  items/{id}                                   Rec   one product (STAC Item): an interferogram, a catalogue, a clip
subscriptions/{id}                             Decl  a consumer's live feed: streams, filters, delivery
qualityMetrics                                 Der   availability, latency, gaps, noise PSD, timing quality
```

**Station bersifat logis, Platform bersifat fisik.** Stasiun FDSN `XX.STN01` adalah nama terpublikasi yang muncul di header
miniSEED, katalog, dan makalah. Platform `stn01` adalah boks di lapangan. Keduanya biasanya cocok, tetapi tidak selalu:

- Saat awan panas menghancurkan sebuah boks dan boks itu dibangun kembali 300 m dari sana, platformnya berubah dan kode
  stasiunnya tetap. Pengguna data melihat satu stasiun yang berkesinambungan dengan epoch baru.
- Satu platform dapat menampung dua stasiun FDSN dari dua lembaga.
- Stasiun kampanye sementara memiliki kode stasiun tetapi dapat berpindah antarplatform.

Sebuah Station mencatat platform mana yang dipetakannya dari waktu ke waktu dengan pengikatan yang mirip Installation
(`stationSitings`). Epoch sebuah Stream **diturunkan**: platform menelusuri rantai station → platform → position →
equipment → connection → digitizer, dan mengambil kalibrasi yang berlaku pada setiap saat. Epoch turunan memuat respons
lengkap. Itulah yang diekspor StationXML dan yang dipakai dekonvolusi.

**Stream** (sumber daya utama yang dideklarasikan):

```yaml
apiVersion: streams.openkaldera.org/v1
kind: Stream
metadata:
  name: projects/volcano1/locations/id-obs1/networks/xx/stations/stn01/streams/00-hhz
  externalIds: { fdsn: "FDSN:XX_STN01_00_H_H_Z" }
spec:
  observedProperty: /observedProperties/ground-velocity
  orientation: { azimuthDeg: 0, dipDeg: -90 }
  sampleRateHz: 100
  dataClass: waveform              # waveform | telemetry | media | raster | event
  priorityClass: critical
  source: { position: platforms/stn01/positions/vault-pier, port: digitizer:1 }
  featureOfInterest: /volcanoes/999999
  dataPolicy: organizations/national-agency/dataPolicies/open-after-30d
status:
  conditions:
    - { type: Configured, status: "True" }   # agen melaporkan pemetaan driver
    - { type: Flowing,    status: "True" }   # cuplikan tiba dalam N periode terakhir
    - { type: Complete,   status: "False", reason: GapsLast24h }
    - { type: Calibrated, status: "True" }
  latencyP95Seconds: 4.2
  currentEpoch: epochs/7
```

#### Jenis aliran

Ada banyak jenis aliran. Semuanya memiliki kontrak Stream yang sama: nama, properti yang diamati, objek pengamatan (feature
of interest), sumber, DataPolicy, serta kondisi status untuk mengalir, lengkap, dan tepat waktu. Perbedaannya ada pada dua
sumbu: **cara pencuplikannya** (yang menentukan arti "lengkap") dan **apa yang dimaksud dengan satu nilai** (yang menentukan
format rekaman).

| Pencuplikan | Arti | "Lengkap" berarti | Contoh |
|---|---|---|---|
| `regular` | Laju cuplik tetap | Setiap cuplikan yang diharapkan ada (hitung cuplikannya) | Bentuk gelombang seismik dan infrasonik, tilt, DAS, RSAM |
| `irregular` | Nilai pada waktu yang bervariasi, dengan irama yang diharapkan | Tidak ada jeda yang lebih lama daripada yang dibolehkan irama itu | Cuaca, baterai dan kondisi kesehatan, bacaan penganalisis gas, bacaan manual |
| `segment` | Satu berkas atau objek per interval | Setiap segmen yang diharapkan ada | Berkas GNSS RINEX per jam, gambar kamera setiap menit, klip video, spektrum DOAS, frame termal, pemindaian GBInSAR |
| `event` | Kejadian diskret, tanpa irama | Tidak didefinisikan. Keaktifannya diketahui dari heartbeat. | Deteksi, pemicu, pick, alarm |

| Jenis (`spec.kind`) | Pencuplikan | Satu nilai | Format rekaman saat dikirim | Saat disimpan | API baca |
|---|---|---|---|---|---|
| `waveform` | regular | count bilangan bulat (atau float) | miniSEED 3 | object store (tata letak SDS), terindeks | SeedLink, FDSNWS dataselect, Arrow Flight |
| `scalar` | regular atau irregular | sebuah angka dengan satuan UCUM | Rekaman telemetri (Protobuf atau JSON), atau miniSEED 3 jika regular | ClickHouse (hot), Iceberg (arsip) | SensorThings, OGC API EDR, SQL |
| `vector` | irregular | beberapa angka (misalnya posisi GNSS dengan kovariansinya) | Rekaman telemetri | ClickHouse, Iceberg | SensorThings, SQL |
| `log` | irregular | teks | miniSEED 3 dengan pengodean teks (kanal SEED `LOG`) | object store | FDSNWS dataselect |
| `spectrum` | segment | sebuah array atas frekuensi atau panjang gelombang (DOAS, PSD) | Objek segmen dan metadata | object store, Zarr | API data |
| `image` | segment | gambar diam atau frame raster (kamera visual atau termal) | Objek segmen dan metadata | object store | presigned URL, STAC |
| `video` | segment | sebuah klip | Objek segmen dan metadata, HLS untuk pemutaran | object store | presigned URL |
| `raster` | segment | sebuah cakupan spasial (coverage; InSAR, GBInSAR, DEM) | Objek segmen dan metadata | Cloud-optimized GeoTIFF, Zarr v3 | STAC, OGC API Coverages |
| `file` | segment | berkas opak dalam format yang dikenal (RINEX, berkas vendor) | Objek segmen dan metadata | object store, dialamatkan menurut isi | API data |
| `event` | event | rekaman terstruktur (deteksi, pick, alarm) | Rekaman peristiwa (CloudEvents) | PostgreSQL, Iceberg | FDSNWS event, API data |

Aturan:

- Byte segmen tidak pernah melewati bus peristiwa. Byte sebuah segmen masuk ke object store, dan bus hanya membawa rekaman
  metadatanya (aliran, rentang waktu, ukuran, SHA-256, dan lokasi). Dengan begitu Kafka tetap kecil dan cepat.
  `POST /v1/segments:upload` milik ingest memeriksa producer, bahwa aliran itu berjenis segmen, dan bahwa rentangnya paling
  lama dua interval, menghitung hash isi selagi diterima, dan menolaknya jika tidak cocok dengan `X-Content-SHA256`. Byte
  disimpan di `segments/<sid>/<year>/<day>/<sha256>` (`SEGMENTS_BACKEND=s3`, bucket `kaldera-segments`, di produksi),
  sehingga pengiriman ulang tidak menyimpan apa pun yang baru; rekamannya masuk ke `segment.meta.v1`, dan 200 berarti
  keduanya sudah terjadi. Projector mengindeks rekaman itu di `segment_index` ClickHouse, dan API data menyajikan
  `GET /v1/segments` (berkas-berkas sebuah aliran), `GET /v1/segments/content` (satu berkas, hanya jika hash itu milik
  aliran tersebut), dan `GET /v1/segments/completeness` (interval yang diharapkan, ada, dan hilang).
- Aliran turunan juga memiliki jenis. RSAM adalah aliran `scalar`, `regular` pada 1 per menit, yang diturunkan dari bentuk
  gelombang.
- Blok status GCF dari sebuah digitizer menjadi aliran `log` (`FDSN:XX_STN01__L_O_G`), sehingga teks kondisi kesehatan
  diarsipkan dan dapat dicari seperti aliran lainnya.
- Setiap jenis memiliki adaptornya sendiri di lapisan akuisisi dan pemeriksaan kelengkapannya sendiri di lapisan aliran.
  Kontrak Stream di atasnya tetap sama.

Foto, video, survei, dan dokumen yang dilampirkan pada objek registri (`POST /v1/attachments`) disimpan menurut SHA-256-nya,
sehingga unggahan ulang hanya disimpan sekali, dengan pengunggah, waktu, tipe, ukuran, dan klasifikasi objek pemiliknya.
Setiap jenis memiliki daftar tipe yang diizinkan dan batas ukuran: foto JPEG atau PNG hingga 25 MB, video MP4 hingga 2 GB,
survei CSV, JSON, PDF, atau biner hingga 500 MB, dokumen PDF, teks, atau CSV hingga 100 MB. EXIF dan metadata lokasi foto
dihapus sebelum hash-nya dihitung, sehingga foto sebuah stasiun tidak pernah mengungkap koordinatnya. Video ditolak sampai
metadatanya juga dapat dihapus. Pembacaan lampiran memeriksa akses ke objek pemiliknya.

### 5.6 Komputasi (L5)

```
pipelines/{id}                 Decl  a declared processing graph (detection, RSAM, SO₂ flux, InSAR stacking)
  runs/{id}                    Rec   one execution with inputs, outputs and versions (OpenLineage run)
services/{id}                  Decl  ResearchService: a researcher's container with declared reads and writes
/models/{id}                   Ref   an ML model; versions/{v} with model card, training data lineage, evaluation
deployments/{id}               Decl  a model or pipeline placed on cloud or on edge platforms (selector by traits)
```

- **Pipeline** berjalan di Argo Workflows (batch) atau Flink (streaming). Keluarannya adalah item Dataset atau aliran baru
  (misalnya aliran RSAM yang diturunkan dari `00-hhz`). Aliran turunan memakai sumber daya Stream yang sama dengan
  `spec.derivedFrom` terisi.
- **Model** didaftarkan seperti sumber daya lainnya. Sebuah versi model mencatat data pelatihannya (sebagai lineage),
  kumpulan data evaluasinya, dan `intendedUse`. Model yang tujuan penggunaannya `decision-support` dapat menjadi masukan
  bagi penilaian, tetapi tidak dapat mengubah tingkat aktivitas dengan sendirinya (bagian 5.7).
- **Deployment ke edge** memakai layanan fleet. Selector seperti `traits: [GPU_NPU]` atau `labels: {volcano: "999999"}`
  memilih platform. Pemakaian umum di edge: detektor peristiwa yang memicu pengunggahan klip video resolusi penuh, dan
  pemilihan fase di perangkat untuk menghemat bandwidth.

### 5.7 Vulkanologi (L6): domainnya

```
/volcanoes/{gvp}                                   Ref   global volcano record, keyed by GVP number
  features/{id}                                    Ref   crater, vent, dome, flank, lava flow, drainage
/alertSchemes/{id}                                 Ref   four-level, ground-colour-code, icao-aviation-colour
monitoredVolcanoes/{gvp}                           Decl  this project's working record for one volcano
  hazardMaps/{id}                                  Rec   an issued hazard zone map (KRB), with version and validity
  assessments/{id}                                 Rec   a reviewed activity assessment, with evidence
  notices/{id}                                     Rec   an issued notice: VONA, VAR, VEN, CAP
events/{id}                                        Rec   catalogue event: origin, magnitude, picks, type
observations/{id}                                  Rec   manual and visual observations
forecasts/{id}                                     Rec   a probabilistic forecast run (event tree, model output)
scenarios/{id}                                     Decl  a what-if: dispersal, lahar path, lava flow
```

| Sumber daya | Kegunaan dan bidang utama |
|---|---|
| **Volcano** (global) | Nomor GVP, nama, tipe, titik dan elevasi puncak, negara. Data referensi publik, dipakai bersama oleh semua project. |
| **MonitoredVolcano** | Catatan observatorium untuk satu gunung api: observatorium penanggung jawab, jaringan pemantauan, `alertScheme`, serta `status.alertLevel` dan `status.aviationColourCode`. Kedua bidang status **diturunkan** dari Assessment terbaru yang disetujui. Tidak ada yang mengeditnya secara langsung. |
| **Event** | Peristiwa seismik atau vulkanik. Kosakata jenisnya mencakup VT, LP, VLP, hybrid, episode tremor, letusan, guguran, awan panas, lahar, dan runtuhnya kubah lava. Origin, magnitudo, dan pick mengikuti QuakeML 1.2. `status.evaluation`: automatic, preliminary, reviewed. |
| **Assessment** | Penilaian yang dicatat: keadaan gunung api yang teramati pada suatu waktu, tingkat aktivitas yang diusulkan, buktinya (referensi ke aliran pada jendela waktu, dataset, peristiwa, prakiraan), penulis, dan peninjaunya. Peninjau yang menerbitkannya; penulis hanya dapat menerbitkan miliknya sendiri dengan izin menerbitkan milik sendiri (publish-own). Persetujuanlah yang mengubah tingkat aktivitas. |
| **Notice** | Komunikasi yang diterbitkan. `kind`: VONA (format ICAO, warna penerbangan), VAR (laporan aktivitas), VEN (pemberitahuan erupsi), CAP 1.2 (peringatan publik). Notice dihasilkan dari sebuah Assessment, disetujui, lalu diterbitkan ke kanal-kanalnya. Setelah diterbitkan, isinya tidak pernah diubah. Koreksi adalah notice baru. |
| **Forecast** | Keluaran sebuah metode prakiraan (misalnya pohon peristiwa Bayesian), dengan masukan, versi metode, dan probabilitasnya. Hanya untuk mendukung keputusan. |
| **Scenario** | Simulasi pengandaian (what-if) yang dideklarasikan: sebaran abu (misalnya FALL3D), landaan lahar, aliran lava. Keluarannya adalah item Dataset. |

**Rantai keputusan adalah graf asal-usul.** Setiap pemberitahuan dapat menjawab, melalui referensi yang dicatat: penilaian
mana, bukti mana, versi pipeline mana, epoch aliran mana, peralatan mana, dan kalibrasi mana. Inilah alasan fakta di bagian
5.2 dicatat dan bersifat bitemporal.

```
Notice ─issuedFrom→ Assessment ─evidence→ Event | Dataset item | Stream window | Forecast
                                              │
                         Pipeline run ─used→ Stream epochs ─derivedFrom→ Installation, Connection, Calibration
                                                                            │
                                                                         Equipment ─model→ EquipmentModel
```

## 6. Interoperabilitas: standar sebagai proyeksi

Model disimpan satu kali. Setiap standar adalah ekspor atau API yang dihasilkan darinya.

| Standar | Versi | Yang dihasilkan atau dibaca kaldera |
|---|---|---|
| FDSN StationXML | 1.2 | Jaringan, stasiun, epoch kanal dan respons, dari StreamEpoch turunan |
| FDSN Source Identifiers | 1.0 | ID eksternal aliran, diturunkan dari nama |
| miniSEED | 3 | Rekaman bentuk gelombang saat disimpan dan saat ditransfer |
| Layanan web FDSN | station 1, dataselect 1, availability 1, event 1 | API baca untuk mitra dan pengguna ObsPy |
| SeedLink | 4 | Umpan bentuk gelombang waktu nyata ke dan dari mitra |
| QuakeML | 1.2 (BED) | Ekspor katalog peristiwa |
| OGC SensorThings API | 1.1 (2.0 berada dalam tinjauan publik Des 2025 sampai Jan 2026; adopsi setelah final) | API baca telemetri: Thing = Platform, Sensor = EquipmentModel dan Equipment, Datastream = Stream |
| ISO 19156:2023 (Observations, measurements and samples) dan W3C SOSA/SSN | — | Dasar konseptual Stream, Platform, ObservedProperty, dan Feature of interest |
| I-ADOPT (RDA) | 1.0 | Penguraian properti yang diamati menjadi properti, objek yang diminati, dan konteks |
| UCUM | — | Satuan |
| GeoJSON (RFC 7946), WGS 84 | — | Semua geometri |
| STAC | 1.x | Dataset raster dan produk, pengambilan data satelit |
| DCAT dan EPOS-DCAT-AP | v3 | Pertukaran katalog dengan EPOS dan portal data |
| WOVOdat | — | Ekspor data pemantauan untuk basis data global |
| ICAO VONA (Doc 9766) | — | Pemberitahuan penerbangan |
| OASIS CAP | 1.2 | Peringatan publik |
| CloudEvents | 1.0 | Amplop peristiwa |
| OpenLineage, W3C PROV-O | — | Lineage proses dan graf asal-usul |
| OpenTelemetry | — | Observabilitas platform dan agen |

Karya terdahulu untuk model fisik: sistem metadata `delta` milik GeoNet di Selandia Baru sudah memisahkan jaringan, stasiun,
lokasi, aset, instalasi, dan koneksi, masing-masing dengan rentang waktu. Itulah rancangan operasional yang paling dekat
dengan bagian 5.2 dan layak dibaca sebelum mengimplementasikannya.

## 7. Tempat penelitian bertemu dengan model

Setiap butir di bawah ini diberi label **Terbukti** (dipakai secara operasional), **Berkembang** (dipakai dalam uji coba dan
operasi awal), atau **Penelitian** (sudah dipublikasikan tetapi belum operasional). Model ini sudah menyediakan tempat untuk
masing-masing sekarang, sehingga tidak perlu dirancang ulang ketika penelitian itu matang.

| Bidang | Status | Tempatnya dalam model |
|---|---|---|
| Pemilih fase dan detektor ML (PhaseNet, EQTransformer; SeisBench memiliki lebih dari 80 set bobot pralatih) | Terbukti | Model + Pipeline; menghasilkan Event dengan `evaluation: automatic` |
| Pengindraan akustik terdistribusi pada serat optik di gunung api (Etna, Vulcano, La Palma; RNN-DAS untuk deteksi VT waktu nyata, 2025; SeisBench DAS, pracetak 2026) | Berkembang | Sumber daya Array; Equipment das-interrogator; Platform fibre-cable; prioritas bulk; arsip Zarr |
| Model fondasi seismik (SeisLM, SeisCLIP) | Penelitian | Model dengan `intendedUse: research`; versi hasil fine-tuning didaftarkan beserta lineage-nya |
| InSAR pita L dari NISAR (data pita L publik sejak Juli 2026) bersama Sentinel-1 | Berkembang (NISAR), Terbukti (Sentinel-1) | Platform satelit; pengambilan STAC; Pipeline untuk deret waktu; item Dataset |
| SO₂ satelit (TROPOMI) dan layanan titik panas termal | Terbukti | Item Dataset eksternal; bukti dalam Assessment |
| Inferensi di edge untuk memicu perekaman resolusi tinggi | Berkembang | Deployment ke edge; Command `captureClip`; kelas prioritas bulk |
| Kembaran digital gunung api (prototipe DT-GEO 2022–2025, ESA GET-it, USGS Powell Center) | Penelitian | Scenario + Forecast; estimasi keadaan sebagai item Dataset yang diisi oleh aliran melalui lineage |
| Prakiraan erupsi dengan data terbatas, yang dapat dialihkan antargunung api (EGU 2026) | Penelitian | Forecast dengan versi metode dan evaluasi; hanya untuk mendukung keputusan |
| Pohon peristiwa Bayesian untuk prakiraan erupsi (BET_EF) | Terbukti di beberapa observatorium | Sumber daya Forecast |

Dua aturan berlaku untuk setiap butir dalam tabel:

1. Keluaran mesin masuk ke bidang keputusan hanya sebagai **bukti** yang dirujuk oleh Assessment buatan manusia. Model ini
   mencatat versi model mana yang menghasilkannya.
2. Produk otomatis tidak pernah ditimpa oleh produk yang sudah ditinjau. Versi yang sudah ditinjau adalah catatan baru yang
   menggantikannya, sehingga baseline otomatisnya dapat dievaluasi kemudian.

## 8. Pertanyaan terbuka

1. **Granularitas project.** Satu project per gunung api, atau satu per observatorium? Rekomendasi: satu project operasional
   per observatorium, dan project terpisah untuk setiap kampanye penelitian.
2. **Batas wilayah.** Usulan: satu wilayah per observatorium yang mampu menjalankannya, dan project yang ditampung di
   wilayah nasional bagi yang tidak mampu.
3. **Skema peringatan yang dipakai.** Skema mana yang harus didukung sejak hari pertama: empat tingkat nasional, kode warna
   penerbangan ICAO, dan skema lain untuk negara mitra?
4. **Distribusi pemberitahuan.** Ke kanal mana sebuah Notice diterbitkan: VAAC (yang bertanggung jawab atas wilayah itu),
   sistem nasional seperti sistem informasi gunung api nasional, umpan CAP, dan gateway SMS.
5. **Hak atas data eksternal.** Sumber mitra dan satelit mana yang boleh disimpan, dan dengan lisensi apa.

## Sumber

Rancangan cloud dan platform
- Konvensi API Kubernetes: https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md
- Google API Improvement Proposals: AIP-121, 122, 128, 151, 154, 160, 164: https://google.aip.dev/
- Hierarki sumber daya Google Cloud: https://cloud.google.com/resource-manager/docs/cloud-platform-resource-hierarchy
- AWS ARNs: https://docs.aws.amazon.com/IAM/latest/UserGuide/reference-arns.html
- AWS, Static stability using Availability Zones (Amazon Builders' Library): https://aws.amazon.com/builders-library/static-stability-using-availability-zones/
- AWS, Reducing the scope of impact with cell-based architecture: https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/
- Model aset, hierarki, dan model komposit AWS IoT SiteWise: https://docs.aws.amazon.com/iot-sitewise/latest/userguide/industrial-asset-models.html
- Antarmuka model aset AWS IoT SiteWise (Agustus 2025): https://aws.amazon.com/about-aws/whats-new/2025/08/aws-iot-sitewise-introduces-asset-model-interfaces
- OpenStack Placement: https://docs.openstack.org/placement/latest/
- Zanzibar: Google's consistent, global authorization system (USENIX ATC 2019); OpenFGA: https://openfga.dev/
- CloudEvents: https://cloudevents.io/ · OpenLineage: https://openlineage.io/ · W3C PROV-O: https://www.w3.org/TR/prov-o/

Standar seismologi, geodesi, dan pengamatan
- FDSN StationXML 1.2: https://docs.fdsn.org/projects/stationxml/en/v1.2/overview.html
- FDSN Source Identifiers: https://docs.fdsn.org/projects/source-identifiers/en/latest/definition.html
- miniSEED 3: https://docs.fdsn.org/projects/miniseed3/
- OGC SensorThings API: https://www.ogc.org/standard/sensorthings · Tanggapan publik untuk 2.0: https://www.ogc.org/requests/ogc-seeks-public-comment-on-proposed-ogc-sensorthings-api-version-2-0/
- W3C/OGC SOSA and SSN: https://www.w3.org/TR/vocab-ssn/
- STAC: https://stacspec.org/
- EPOS-DCAT-AP v3: https://epos-eu.github.io/EPOS-DCAT-AP/v3/ · EPOS Volcano Observations TCS (Bull. Volcanol. 2024): https://link.springer.com/article/10.1007/s00445-024-01780-2
- Skema WOVOdat (USGS OFR 2007-1117): https://pubs.usgs.gov/publication/ofr20071117 · Global Volcano Monitoring Infrastructure Database: https://www.frontiersin.org/articles/10.3389/feart.2024.1284889
- GeoNet delta: https://pkg.go.dev/github.com/GeoNet/delta/internal/stationxml
- Smithsonian GVP: https://volcano.si.edu/

Penelitian
- SeisBench: https://arxiv.org/pdf/2111.00786 · SeisBench DAS: https://arxiv.org/pdf/2609.07558
- SeisLM: https://arxiv.org/html/2410.15765v1 · SeisCLIP: https://arxiv.org/pdf/2309.02320
- RNN-DAS, La Palma (2025): https://arxiv.org/pdf/2503.11622
- DAS di Vulcano (Sci. Rep. 2023): https://www.nature.com/articles/s41598-023-31779-2.pdf · Tesis DAS ETH: https://www.research-collection.ethz.ch/items/64ea46af-8599-4268-abfe-b1c7fbbdaa62
- Rilis data pita L NISAR: https://www.earthdata.nasa.gov/news/nisar-l-band-data-released-expanding-record-surface-changes
- Kembaran digital gunung api: USGS Powell Center https://www.usgs.gov/centers/john-wesley-powell-center-for-analysis-and-synthesis/science/a-digital-twin-accelerate · Abstrak EGU26 https://meetingorganizer.copernicus.org/EGU26/EGU26-9859.html, https://meetingorganizer.copernicus.org/EGU26/EGU26-18997.html
