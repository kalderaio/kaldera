<!-- Translated from ../../analysis/notebooks.md version e49b184b5629 -->

# Notebook

Peneliti membuka **Notebook** di konsol dan mendapat JupyterLab miliknya sendiri. Notebook mereka membaca dan menulis
data platform melalui API-nya, dengan akses mereka sendiri, dan tidak menjangkau apa pun selain itu.

## Untuk peneliti

- **Buka Notebook** di konsol. Pada kali pertama, server Anda memerlukan satu menit untuk mulai berjalan.
- **Folder home Anda** menyimpan pekerjaan Anda di antara sesi. `starters/` berisi contoh: stasiun dan waveform, RSAM
  dan spektrogram, katalog dan kegempaannya, serta memilih fase ke dalam katalog Anda sendiri.
- **Membaca data** tidak memerlukan penyiapan:

  ```python
  from kaldera import Client

  c = Client()
  inv = c.get_stations(level="channel")
  st = c.get_waveforms("XX", "ST01", "*", "HHZ", "2026-12-01T00:00:00", "2026-12-01T01:00:00")
  ```

  Anda melihat apa yang Anda lihat di konsol: stasiun, katalog, dan peristiwa yang boleh Anda baca, dan Anda memilih
  fase hanya di tempat Anda boleh melakukannya.
- **Biarkan konsol tetap terbuka** selama Anda bekerja. Konsol memperbarui akses notebook Anda setiap 45 menit. Jika
  konsol tertutup selama lebih dari satu jam, panggilan gagal dengan pesan untuk membuka kembali Notebook; buka, lalu
  jalankan lagi selnya.
- **Server yang menganggur berhenti** setelah satu jam. Berkas Anda tetap ada.
- **Paket:** image-nya berisi SDK, ObsPy, NumPy, SciPy, pandas, dan Matplotlib. Server Anda tidak memiliki akses
  internet, jadi mintalah tim platform menambahkan paket ke image.

## Siapa yang boleh memakainya

Notebook adalah aplikasi seperti aplikasi lain: orang memerlukan `app_user` pada `app:notebooks`, yang diberikan
kepada seseorang atau sebuah grup di aplikasi Identitas & akses. Preset **External researcher** sudah mencakupnya. Apa
yang boleh dilakukan sebuah notebook adalah irisan antara apa yang boleh dilakukan orangnya dan apa yang
dideklarasikan aplikasi Notebook (`console/apps/notebooks/src/index.tsx`): membaca stasiun, aliran, waveform,
peristiwa, dan katalog, serta memilih fase di dalam katalog.

## Isolasi

| | |
|---|---|
| Satu server per orang | kontainernya sendiri, tanpa hak istimewa, tanpa capability, root hanya baca, tanpa token service account |
| Satu home per orang | volume miliknya sendiri (10 GiB di kluster); tidak ada volume lain yang dipasang |
| Jaringan | hanya proksi `/api` milik konsol, API hub, dan DNS; tidak ada basis data, OpenFGA, OpenBao, Kafka, server lain, atau internet |
| Token | tidak ada di lingkungan server; SDK meminta token orang itu yang sedang berlaku kepada hub |
| Sumber daya | CPU dan memori menurut grup (`NOTEBOOKS_LIMITS`), kuota namespace, server yang menganggur dihentikan |

**Proses masuk.** Hub memiliki origin sendiri, karena keluaran notebook dapat menjalankan HTML dan JavaScript apa pun,
yang jika berada di origin konsol dapat bertindak dengan sesi konsol. Konsol menampilkan hub di dalam bingkai; halaman
masuk hub meminta token kepada konsol melalui `postMessage` (masing-masing pihak hanya menerima origin pihak lainnya)
dan mengirimkannya ke hub sebagai JSON. Token itu ditukar untuk audience `notebooks`, yang diperiksa hub ke IAM
(`GET /v1/me`). Hub memasukkan orang itu dengan emailnya dan menyimpan token di auth state miliknya yang terenkripsi.
Konsol menyerahkan token baru sebelum token lama kedaluwarsa, dalam bingkai tersembunyi. Server membaca token yang
sedang berlaku dari `GET /hub/api/kaldera/token` dengan token API hub miliknya sendiri
(`deploy/notebooks/hub/kaldera_hub.py`). Pemrosesan tanpa pengawasan seharusnya berada di sebuah aplikasi dengan
service principal sendiri, karena notebook kehilangan akses dalam waktu satu jam setelah konsol ditutup.

`make e2e-notebooks` memeriksa semua ini di komputer ini dengan proses masuk sungguhan sebagai peneliti eksternal.

## Menjalankannya secara lokal

Ketika demo sedang berjalan (`scripts/local/demo.sh up`):

```sh
make notebooks-up      # membangun image, menjalankan JupyterHub di :8000 dan proksi platform
make e2e-notebooks     # pengujian unit, lalu pemeriksaan ujung ke ujung
make notebooks-down    # menghentikan hub dan setiap server; volume home dipertahankan
scripts/local/notebooks.sh reset   # juga menghapus basis data hub dan setiap volume home
```

Secara lokal, server adalah kontainer Docker pada jaringan internal (`kaldera-notebooks`) yang anggota lainnya hanya
hub dan sebuah proksi yang meneruskan `/api/<service>/` ke layanan-layanan. Docker tidak dapat membatasi ukuran volume
lokal, sehingga batas home 10 GiB hanya berlaku di kluster.

## Di kluster

- **Hub** berada di namespace platform (`deploy/k8s/base/notebooks`): satu replika, dengan state pada sebuah volume
  dan kunci auth state dari OpenBao pada `notebooks/hub` (`crypt-key`, 64 karakter heksadesimal).
- **Server milik orang-orang** berada di `kaldera-notebooks` (`deploy/k8s/notebooks`, aplikasi ArgoCD `notebooks`):
  Pod Security `restricted`, kebijakan jaringan tolak-secara-bawaan, sebuah kuota, dan sebuah Role yang mengizinkan
  hub mengelola hanya pod dan volume claim di sana.
- **Host-nya** adalah `notebooks.<domain>` (ingress pada overlay kantor). Bangun konsol dengan
  `VITE_NOTEBOOKS_URL=https://notebooks.<domain>` agar aplikasi mengetahui hub-nya dan kebijakan keamanan konsol
  mengizinkan hub ditampilkan di dalam bingkai.
- **Image:** `deploy/images/notebook-hub.Dockerfile` dan `deploy/images/notebook.Dockerfile`, dari mirror Harbor dan
  PyPI.
