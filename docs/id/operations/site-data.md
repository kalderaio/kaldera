<!-- Translated from ../../operations/site-data.md version d52224b1e94e -->

# Bundel data lokasi

Sebagian besar data induk observatorium dimasukkan secara manual di aplikasi: gunung api dan penyetelannya, siapa yang
boleh melakukan apa dan di mana, tim piket, kontak peringatan publik, serta sungai dan alat ukur lahar. Bundel data
lokasi memuat semuanya sebagai berkas YAML, satu per area, sehingga observatorium kedua atau ketiga dapat memulai dari
salinan yang sudah ditinjau alih-alih mengetiknya ulang, dan setiap perubahannya melewati tinjauan di kontrol versi.

`sitedata` (`platform/cmd/sitedata`) mengekspor bundel dari lokasi yang sedang berjalan, menunjukkan apa yang akan
diubah oleh sebuah impor, dan menerapkannya area demi area. Alat ini hanya berkomunikasi dengan API layanan, rute yang
sama dengan yang dipakai konsol, dengan token milik orang yang masuk: sebuah impor memerlukan izin orang itu di setiap
layanan yang ditulisinya, setiap layanan mengaudit setiap perubahan atas nama orang itu, dan tidak ada yang menulis
langsung ke basis data.

## Isi bundel

```
site/
  bundle.yaml        format, site name, export time, the areas in it
  platform.yaml      settings: observatory name, defaults, support, notice, sign-in policy
  volcanoes.yaml     area: volcanoes, kind: events.volcanoes, scopes: {volcano1: {...}}
  criteria.yaml
  alert-routing.yaml
  deformation.yaml   locations: included, restricted: [scopes.*.stations[].lon, ...]
  infrasound.yaml
  thermal.yaml       volcanoes: {...}, cameras: {<stream id>: {..., rois: [...]}}
  people.yaml        users, groups, bindings
  oncall.yaml        teams, rules
  broadcast.yaml     settings, channels, organisations, groups, contacts, suppressions, templates
  aviation.yaml      settings, recipients
  lahar.yaml         rivers, points, gauges, detectors
  gas.yaml           instruments, fumaroles, thresholds
```

| Area | Layanan | Isi |
|---|---|---|
| `platform` | iam | Nama observatorium, nilai bawaan untuk pengguna baru, kontak dukungan, pemberitahuan, dan kebijakan masuk. |
| `volcanoes` | events | Dokumen pengaturan gunung api (`events.volcanoes`). |
| `criteria` | alarms | Aturan prakiraan: kriteria alarm multiparameter per gunung api (`alarms.criteria`). |
| `alert-routing` | events | Tujuan pengiriman peringatan peristiwa (`events.routing`). `secret` sebuah kanal adalah nama berkas di penyimpanan rahasia. |
| `deformation` | deformation | Jaringan GNSS, tilt, dan EDM (`deformation.network`). |
| `infrasound` | infrasound | Larik dan pengolahannya (`infrasound.arrays`). |
| `thermal` | thermal | Pengaturan titik panas per gunung api; kalibrasi dan wilayah pengukuran per kamera. |
| `people` | iam | Orang (email, nama, kedaluwarsa akun), grup dan anggotanya, serta binding setiap orang dan grup. |
| `oncall` | alarms | Tim piket dengan rotasi dan eskalasinya (jadwal piket mengikuti keduanya), dan aturan penerusan alarm. |
| `broadcast` | broadcast | Kebijakan pengiriman, pengaturan kanal, organisasi, grup, kontak dengan persetujuannya, daftar blokir, dan templat. |
| `aviation` | aviation | Pengaturan dan penerima VONA. |
| `lahar` | lahar | Sungai dengan ambang dan pengaturan peringatannya, tempat-tempat di sepanjang sungai, penakar hujan, dan detektor aliran. |
| `gas` | gas | Instrumen, fumarol, dan ambang fluks per gunung api. |

Area yang memiliki jenis dokumen pengaturan memakai format ekspor jenis itu, dalam YAML. Area lainnya memuat catatan,
yang ditulis dengan urutan kolom tetap. Catatan dicocokkan antara bundel dan lokasi dengan kunci alami, tidak pernah
dengan id yang dibuat oleh sebuah lokasi: sungai menurut gunung api dan nama, titik atau detektor menurut sungai dan
nama, tim, templat, atau grup menurut nama, penerima atau entri daftar blokir menurut kanal dan alamat, binding menurut
principal, sumber daya, dan peran, grup atau instrumen gas menurut id-nya. Kontak adalah orang, dan nama yang sama
sering terjadi: kontak dicocokkan menurut email pertamanya (dibandingkan dalam huruf kecil), jika tidak ada menurut
nomor telepon pertamanya (dibandingkan sebagai E.164, sehingga `0812…` dan `+62812…` cocok), jika tidak ada juga menurut
namanya. Rujukan ke catatan lain ditulis sebagai kunci catatan itu, seperti `river: volcano1/Kali Gamma`,
`warning: {template: Lahar warning, groups: [Village heads]}`, atau `broadcast_contact: agus.salim@example.org`, dan
impor menerjemahkannya ke id di lokasi itu. Rujukan ke kontak juga boleh menyebut salah satu email atau nomor
teleponnya, atau namanya jika tidak ada kontak yang memakai nama itu sebagai kuncinya. Kunci harus unik: validasi
menolak dua catatan dengan kunci yang sama dalam satu bundel, dan catatan yang kuncinya cocok dengan dua catatan di
lokasi akan diblokir; untuk kontak, pesannya menyebut kontak-kontak itu dan menjelaskan cara membedakannya (beri salah
satunya email atau nomor telepon). Rujukan yang dapat berarti beberapa kontak ditolak dengan cara yang sama.

`sitedata areas` menampilkan daftar area. Bundel demo lokal, yaitu dokumen pengaturan yang menjadi isi awal
layanan-layanannya, ada di `deploy/local/sitedata/`.

## Apa yang tidak pernah dimuat bundel

- **Kredensial.** Tidak ada kata sandi, token, kunci API, atau kredensial kanal: layanan tidak pernah mengembalikannya,
  dan validasi menolak bundel yang memiliki kolom dengan nama seperti itu (`password`, `token`, `api_key`,
  `smtp_password`, `bot_token`, dan sebagainya). Setelah impor, atur kredensial kanal di Siaran → Kanal.
- **Aktivitas.** Alarm, pemberitahuan, siaran, pembacaan, penggantian dan pertukaran jadwal piket, serah terima, dan
  riwayat bukan data induk.
- **Kolom yang dikelola server:** id, waktu, versi, jumlah, status tinjauan.

Koordinat stasiun bersifat terbatas. Area yang memuatnya mencantumkan `locations: included` dan mendaftar kolomnya di
bawah `restricted`. Untuk mengekspornya diperlukan `registry.network.readPreciseLocation` pada platform; tanpa izin itu
ekspor berhenti, dan `-withhold-locations` menghilangkan koordinat itu serta menandai areanya `locations: withheld`.
Dokumen pengaturan yang koordinatnya ditahan tidak dapat diimpor (impor itu akan menghapus koordinatnya). Pada area
catatan yang koordinatnya ditahan, impor membiarkan koordinat di lokasi apa adanya dan tidak dapat menambahkan catatan
yang memerlukannya.

## Mengekspor, meninjau, mengimpor

Masuklah dengan faktor kedua dan simpan token dalam berkas yang hanya dapat Anda baca. Untuk demo lokal:

```sh
umask 077
scripts/local/mfa-signin.py http://localhost:5173/api/iam EMAIL PASSWORD |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' > ~/.kal-token
export SITEDATA_URL=http://localhost:5173 SITEDATA_TOKEN_FILE=~/.kal-token
```

Di produksi, `SITEDATA_URL` adalah alamat konsol. Kemudian:

```sh
sitedata export site/                          # semua area; -areas lahar,gas untuk sebagian
sitedata validate site/                        # luring
sitedata import site/                          # uji coba tanpa menulis: apa yang akan ditambah, diubah, atau diblokir
sitedata import -areas broadcast -apply site/  # menulis satu area
```

Uji coba (dry run) tidak menulis apa pun. Uji coba menampilkan setiap catatan atau dokumen yang akan ditambahkan (`+`)
atau diubah (`~`), dengan kolom yang berubah beserta nilai lama dan barunya, serta apa yang diblokir (`!`) dan
alasannya; `-v` juga menampilkan apa yang hanya ada di lokasi, dan `-json` mencetak rencananya untuk dipakai skrip.
Impor tidak pernah menghapus apa pun. Dokumen pengaturan melewati rute impor milik layanannya sendiri, yang memvalidasi
dan menulis semua cakupan dalam satu transaksi. Catatan ditulis satu per satu, area diproses menurut urutan
ketergantungan (misalnya Broadcast sebelum Lahar dan Aviation), dan setiap area direncanakan lagi tepat sebelum
diterapkan, sehingga menemukan apa yang dibuat oleh area-area sebelumnya. Menjalankan impor yang sama dua kali tidak
menulis apa pun pada kali kedua.

Ada beberapa hal yang tidak dapat dilakukan impor, dan impor memberitahukannya:

- **Orang baru.** Untuk masuk diperlukan kata sandi, yang tidak pernah dimuat bundel. Buat orang itu di Identitas &
  akses, lalu impor lagi untuk grup dan binding-nya.
- **Persetujuan templat.** Templat yang baru atau diubah berstatus draf; orang lain mengajukan dan menyetujuinya di
  Siaran.
- **Nama yang hanya dapat diubah oleh orangnya sendiri.** Nama tampilan seseorang ditampilkan untuk ditinjau tetapi
  tidak ditulis.

### Faktor kedua dan verifikasi ulang

Mengubah siapa yang boleh melakukan apa (anggota grup dan binding) dan kebijakan masuk (`security.mfa`) memerlukan
faktor kedua dari sepuluh menit terakhir. Jika faktor kedua pada token lebih lama dari itu, layanan menolak dengan
`403 mfa_required`, dan impor berhenti di sana dengan sebuah pesan: masuk lagi, tulis token baru ke berkas, dan jalankan
impor lagi. Impor hanya menerapkan apa yang masih berbeda.

### Validasi di `make check`

`make check` menjalankan pengujian platform, yang memvalidasi setiap bundel di bawah `deploy/` (setiap direktori bernama
`sitedata` yang memiliki `bundle.yaml`): formatnya, area dan kolom yang dikenal, kunci catatan yang ada dan unik,
rujukan yang dapat ditemukan di dalam bundel, penandaan koordinat, tidak adanya kredensial, serta dokumen gunung api,
penerusan, dan kriteria terhadap validator milik layanan itu sendiri. Dokumen deformasi, infrasonik, dan termal
diperiksa oleh layanannya saat uji coba (dry run). Sebuah pengujian juga memeriksa bahwa setiap kolom dan rute yang
dipakai bundel ada dalam kontrak layanan.
