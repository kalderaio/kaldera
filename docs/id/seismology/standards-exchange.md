<!-- Translated from ../../seismology/standards-exchange.md version 56448797b5d0 -->

# Pertukaran standar: SeisComP, katalog regional, dan ObsPy

Kaldera bertukar data dengan sistem lain hanya melalui layanan standar: SeedLink untuk waveform waktu nyata, layanan
web FDSN untuk waveform, metadata stasiun, dan peristiwa, StationXML untuk inventaris, dan QuakeML 1.2 untuk katalog.
Karena itu, sistem SeisComP, jaringan regional atau nasional, katalog ISC atau EMSC, atau skrip ObsPy dapat berada di
sisi mana pun, dan setiap bagian dapat diganti tanpa pengonversi buatan kami sendiri.

Semua yang ada di bawah ini memerlukan bearer token, kecuali jika disebutkan lain. Klien ObsPy mengirimkannya dengan
`client.request_headers["Authorization"] = "Bearer <token>"`. Modul SeisComP yang tidak dapat mengirim header
memerlukan proksi di depannya yang menambahkan header itu untuk akun layanan dengan peran hanya baca.

## Sekilas tentang layanannya

| Arah | Standar | Tempat |
|---|---|---|
| Waveform keluar, waktu nyata | SeedLink 3 dan 4 | `seedlink` di port 18000 (LAN observatorium, tanpa autentikasi) dan 18500 (TLS, `AUTH JWT`) |
| Waveform masuk, waktu nyata | SeedLink 4 | `federate` menarik satu server SeedLink 4 ke ingest |
| Waveform keluar, arsip | fdsnws-dataselect 1 | `/fdsnws/dataselect/1/` di fdsnws |
| Stasiun keluar | fdsnws-station 1 (StationXML 1.2) | `/fdsnws/station/1/` di fdsnws |
| Stasiun masuk | StationXML 1.2, XML inventaris SeisComP | `inventory import`, dan Stasiun → Inventaris stream → Impor di konsol |
| Peristiwa keluar | fdsnws-event 1.2 (QuakeML 1.2 BED, teks) | `/fdsnws/event/1/` di fdsnws, disajikan oleh events |
| Peristiwa keluar, berkas | QuakeML 1.2 BED | `GET /v1/events/quakeml`, `GET /v1/events/{id}/quakeml` di events |
| Peristiwa masuk | QuakeML 1.2 BED | `POST /v1/catalogues/{id}/import` di events, dan Picker → Katalog → Impor |

Melalui gateway konsol, URL dasar FDSN adalah `https://<console>/api/fdsnws`, sehingga
`Client("https://<console>/api/fdsnws")` milik ObsPy menemukan `/fdsnws/event/1/query` dan yang lainnya di bawah URL
itu.

## SeedLink

**Dari kaldera ke SeisComP.** Plugin `seedlink` milik SeisComP, `chain_plugin` (atau `slarchive`, `scart`,
`slinktool`), terhubung ke port 18000 di jaringan observatorium seperti ke server SeedLink 3 mana pun. Konfigurasikan
sumber `chain` di SeisComP dengan `address = <host>:18000` dan aliran yang akan diambil. Port 18000 tidak memiliki
autentikasi, sehingga harus tetap berada di LAN observatorium. Sistem di wilayah lain memakai listener TLS di 18500,
yang memerlukan klien SeedLink 4 yang mengirim `AUTH JWT <token>` dan hanya menampilkan aliran yang boleh dibaca token
itu.

**Dari SeisComP ke kaldera.** `federate` menarik server SeedLink 4 ke ingest (`FEDERATE_SOURCE=<host>:<port>`,
`FEDERATE_STATIONS=XX_*`). Sistem SeisComP yang server seedlink-nya memakai SeedLink 4 dapat langsung memasok kaldera.
Untuk server SeedLink 3 yang lebih lama, letakkan ringserver di antara keduanya: ringserver mengumpulkan aliran
SeedLink 3 dan menyajikannya sebagai SeedLink 4. Aliran harus ada di registri sebelum datanya diterima, jadi impor
stasiunnya terlebih dahulu (di bawah).

## Metadata stasiun

**Keluar.** `fdsnws-station` menyajikan StationXML 1.2 pada tingkat jaringan, stasiun, kanal, dan respons. SeisComP
mengonversinya dengan `fdsnxml2inv`:

```sh
curl -H "Authorization: Bearer $TOKEN" \
  "https://<console>/api/fdsnws/fdsnws/station/1/query?network=XX&level=response" -o xx.xml
fdsnxml2inv xx.xml > xx.scml
scinv merge xx.scml -o inventory.xml   # atau: seiscomp update-config setelah menyalin ke etc/inventory
```

**Masuk.** `inventory import` dan Stasiun → Inventaris stream → Impor di konsol membaca StationXML 1.2 dan XML
inventaris SeisComP. Keduanya menampilkan perubahan sebagai diff sebelum disimpan. Dari SeisComP, ekspor dengan
`scxmldump -fI -d <db> -o inv.scml` atau konversi dengan `inv2fdsnxml`.

Mengekspor, mengimpor, lalu mengekspor lagi menghasilkan StationXML yang sama. Ini berlaku untuk tahap pole-zero, FIR,
koefisien (termasuk IIR), dan polinomial, desimasi, gain tahap, sensitivitas, komentar, operator, lokasi, dan
peralatan. Sebuah golden test di fdsnws memeriksanya. Respons itu juga disajikan sebagai JSON di
`GET /api/fdsnws/v1/response`.

## Peristiwa keluar: fdsnws-event

`/fdsnws/event/1/query` mengikuti fdsnws-event 1.2. Yang didukung:
- `starttime`/`endtime` (bawaan: 30 hari terakhir);
- sebuah kotak, atau `latitude`/`longitude` dengan `minradius`/`maxradius` dalam derajat;
- `mindepth`/`maxdepth` dalam km, `minmagnitude`/`maxmagnitude`, `magnitudetype`;
- `eventtype` sebagai jenis QuakeML atau kode lokal, dengan wildcard `*` dan `?`;
- `includeallorigins`, `includeallmagnitudes`, `includearrivals`;
- `eventid`, `limit`/`offset`, `orderby` (time, time-asc, magnitude, magnitude-asc);
- `catalog`, yaitu id katalog dengan main sebagai bawaan; `contributor`; `updatedafter`;
- `format=xml|text` dan `nodata=204|404`.

`version`, `application.wadl`, `catalogs`, dan `contributors` juga tersedia. Pembacaan mengikuti aturan yang sama
dengan API peristiwa: katalog yang tidak boleh dibaca pemanggil ditolak, dan peristiwa yang ditolak atau dihapus tidak
disertakan.

QuakeML-nya adalah QuakeML 1.2 BED dan lolos validasi terhadap skema resmi. Setiap peristiwa memuat:
- origin-nya, yang diutamakan lebih dulu, dengan ketidakpastian, kualitas, serta mode dan status evaluasi;
- arrival yang merujuk ke pick, dan pick dengan onset serta polaritas gerakan pertama;
- amplitudo, magnitudo stasiun dengan kontribusinya (stasiun yang dikecualikan berbobot 0), dan magnitudo;
- informasi pembuatan: lembaga, penulis, waktu, dan versi.

Pengenal sumber daya berbentuk `smi:<authority>/<kind>/...`. Otoritasnya ditetapkan per instalasi dengan
`EVENTS_QUAKEML_AUTHORITY`, sehingga dua observatorium tidak pernah membuat pengenal yang sama. Jenis vulkanik
dipetakan ke jenis peristiwa QuakeML. Kode lokal dan namanya tetap ada di deskripsi peristiwa, sedangkan durasi,
energi, dan usulan pengklasifikasi masuk ke komentar. Peristiwa yang diimpor mempertahankan lembaga sumber dan jenis
QuakeML-nya.

Katalog belum menyimpan mekanisme fokus. Picker menghitungnya dari polaritas P selama analis bekerja. Polaritasnya
sendiri diekspor pada pick, sehingga penerima dapat menghitung mekanisme yang sama.

```python
from obspy.clients.fdsn import Client
c = Client("https://<console>/api/fdsnws", _discover_services=False,
           service_mappings={"event": "https://<console>/api/fdsnws/fdsnws/event/1"})
c.request_headers["Authorization"] = "Bearer " + token
cat = c.get_events(starttime="2026-11-01", endtime="2026-12-01", minmagnitude=1, includearrivals=True)
```

SeisComP membaca QuakeML yang sama. `sccnv -i qml1.2:events.xml -o trunk:events.scml` mengonversinya ke SCML, dan
`scdispatch -i events.scml` memuatnya ke basis data SeisComP. `fdsnws` di SeisComP juga dapat menjadi proksinya.

## Peristiwa masuk: katalog eksternal

Peristiwa milik lembaga lain tidak pernah masuk ke katalog observatorium sendiri. Peristiwa itu masuk ke **katalog
eksternal**: katalog berjenis `external` yang pengaturannya menyebutkan lembaganya (`settings.source.agency`), secara
opsional layanan peristiwa FDSN-nya (`settings.source.fdsnws`, sebuah URL dasar), dan toleransi pencocokannya
(`settings.match`: `time_s`, `distance_km`, dan `magnitude`; bawaannya 10 s, 30 km, dan 1). Tidak ada aplikasi
otomatis yang berjalan di dalamnya. Tidak ada yang membuat atau menyalin peristiwa ke dalamnya secara manual.

Sebuah impor selalu dipratinjau terlebih dahulu, sebagai rencana. Impor membaca dokumen QuakeML yang diunggah, atau
hasil kueri ke fdsnws-event milik sumber untuk suatu periode dan lingkaran di sekitar puncak gunung api (150 km secara
bawaan). Rencana itu menyebutkan peristiwa mana yang baru, mana yang mengubah peristiwa yang sudah diimpor (dicocokkan
dengan public id dari sumbernya), mana yang tidak berubah, dan mana yang dilewati (tanpa origin, nilai yang salah).
Rencana itu juga mencocokkan setiap peristiwa yang masuk dengan katalog lokal (main secara bawaan) menurut waktu
origin, jarak episenter, dan magnitudo. Peristiwa lokal tanpa origin dibandingkan pada arrival pertamanya dengan
perkiraan waktu tiba gelombang P dari peristiwa yang masuk di puncak. Menerapkan rencana memerlukan peran peninjau
pada katalog eksternal itu. Setiap peristiwa menyimpan sumbernya: lembaga, public id, URL kueri atau nama berkas,
serta siapa yang mengimpornya dan kapan.

Pemakaian yang umum adalah menarik peristiwa tektonik milik lembaga regional di sekitar gunung api dan menampilkannya
di atas katalog lokal. Picker → Katalog → *katalog eksternal* → Bandingkan dengan main menggambar keduanya pada peta
dan sumbu waktu, dengan pasangan yang cocok dihubungkan. `GET /v1/catalogues/{id}/match` menyajikan perbandingan yang
sama untuk skrip.

Dari SeisComP, ekspor peristiwa sebagai QuakeML lalu impor berkasnya:

```sh
scxmldump -d <db> -E <eventID> -PAMF -o event.scml     # atau -fp dengan daftar peristiwa
sccnv -i trunk:event.scml -o qml1.2:event.xml
# unggah event.xml di Picker → Katalog → <katalog eksternal> → Impor
```

Pengambilan dari sebuah sumber menolak alamat di jaringan privat, sehingga impor tidak dapat dipakai untuk menjangkau
bagian dalam platform. Stack pengembangan yang mengimpor dari layanannya sendiri mengatur
`EVENTS_IMPORT_ALLOW_PRIVATE=true`.

## Memeriksanya

`scripts/e2e/exchange.sh` menjalankan perjalanan bolak-balik data pada stack yang sedang berjalan. Skrip ini membaca
stasiun dan peristiwa melalui FDSN dengan curl dan, jika terpasang, ObsPy. Kemudian skrip ini mengimpor QuakeML milik
katalog main sendiri ke sebuah katalog eksternal dan membandingkan keduanya. Pemeriksaan ObsPy ada di
`scripts/test/conformance/test_exchange_obspy.py` dan `scripts/test/conformance/test_stationxml_obspy.py`. Keduanya
dilewati jika ObsPy tidak ada.
