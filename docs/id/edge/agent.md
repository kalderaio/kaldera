<!-- Translated from ../../edge/agent.md version 47ba5882f2a7 -->

# Agen stasiun

Kode yang berjalan di stasiun: membaca instrumen yang belum memiliki driver di platform, mengirim aliran berkas khusus,
atau melakukan pekerjaan di perangkat sebelum data meninggalkannya. Agen stasiun sudah mengerjakan bagian yang sulit
(penyangga tahan lama yang bertahan saat daya terputus, nomor urut, unggahan yang harus dikonfirmasi platform, percobaan
ulang melalui tautan yang buruk, heartbeat, dan identitas stasiun), sehingga kode khusus hanya menghasilkan pembacaan
dan berkas, lalu menyerahkannya.

Ada dua cara untuk melakukannya, keduanya berjalan langsung (native) di perangkat.

| | Program di stasiun | Driver di dalam agen |
|---|---|---|
| Apa itu | Biner Anda sendiri, dalam bahasa apa pun, yang berkomunikasi dengan agen melalui soket Unix | Kode Go yang dikompilasi ke dalam biner agen khusus |
| Pakai ketika | Anda menginginkan proses, bahasa, siklus rilis, atau pustaka sendiri | Anda menginginkan satu biner dan jam pencuplikan milik agen |
| Go | `github.com/openkaldera/kaldera/edge/sdk/go` (paket `sdk`) | `github.com/openkaldera/kaldera/edge/driver` dan `edge/stationagent` |
| Rust | `edge/sdk/rust` (crate `kaldera-edge`) | Tidak mungkin |
| Python | `edge/sdk/python` (paket `kaldera_edge`) | Tidak mungkin |
| Bahasa lain | API lokal (`contracts/openapi/agent.yaml`): HTTP dan JSON melalui soket. | Tidak mungkin |

Dengan cara mana pun, segala sesuatu setelah penyerahan menjadi urusan agen: pembacaan sudah ada di disk sebelum
panggilan kembali, dan pembacaan itu sampai ke platform satu kali, secara berurutan, selama apa pun tautan terputus.

## Driver di dalam agen

Sebuah driver mengimplementasikan `driver.Driver` (membuka, membaca, kesehatan, menutup) dan mendaftarkan dirinya; agen
khusus mengimpornya, menamai variannya (flavor), dan memanggil `stationagent.Main`:

```go
func init() {
	driver.Register("counter", func(e driver.Env) (driver.Driver, error) { return &counter{station: e.StationID}, nil })
}

func main() {
	stationagent.Flavor = "counter"
	stationagent.Main()
}
```

Varian ini mencegah pembaruan mandiri mengganti agen khusus dengan agen yang tidak memiliki driver-nya. Stasiun
melaporkannya dalam heartbeat dan hanya memasang build yang ditandatangani untuk varian itu. Sebuah peluncuran
memperbarui stasiun dari satu varian, dan rilis agen standar tidak pernah sampai ke stasiun yang memakai agen khusus.
Tanda tangani dan unggah build agen khusus dengan `-flavor counter` (lihat
[Memperbarui agen](fleet.md#memperbarui-agen)). Biarkan `Flavor` kosong hanya untuk agen yang merupakan agen standar
tanpa tambahan apa pun.

Jalankan dengan `AGENT_DRIVER=sim,counter` (driver terdaftar mana pun, dipisahkan koma; `none` untuk tanpa driver). Agen
membaca setiap driver satu kali per interval pencuplikan dan menulis hasilnya bersama-sama. `edge/examples/customagent`
adalah agen lengkap dengan satu driver tambahan.

Instrumen dengan Modbus atau SDI-12 biasanya tidak memerlukan kode: driver bawaan memetakan register dan sensor ke kanal
dari berkas JSON (`deploy/systemd/agent-driver.*.example.json`), yang disebutkan oleh `AGENT_DRIVER_CONFIG`.

- **Modbus** (`edge/internal/drivers/modbus`): TCP, atau RTU melalui konverter serial ke Ethernet (`rtu+tcp://`) atau di
  port lokal (`rtu:/dev/…`). Setiap kanal adalah sebuah titik: slave, tabel holding atau input, register, tipe (int16,
  uint16, int32, uint32, float32), urutan word, dan konversi linear ke satuan teknik. Exception dari perangkat hanya
  melewati titik itu; galat transport menutup koneksi sehingga pembacaan berikutnya mulai dari keadaan bersih.
- **SDI-12** (`edge/internal/drivers/sdi12`): melalui adaptor SDI-12 (TCP atau serial lokal), mengukur dengan `aM!`
  (berakhir saat sensor mengirim service request) atau `aC!`, mengambil hasil dengan `aD0!`…`aD9!`, dan memetakan nilai
  ke kanal menurut indeks dengan konversi linear.

Agen menomori sendiri pembacaan setiap kanal, melanjutkan nomor urut di penyangganya, sehingga driver tidak menyimpan
keadaan. Pembacaan untuk kanal yang tidak tercantum dalam keadaan yang diinginkan milik stasiun dibuang dan dicatat satu
kali di log. Driver yang tidak dapat menjangkau instrumennya mencoba ulang pada setiap pembacaan dan melaporkannya
melalui kesehatannya; agen tetap berjalan. Kedua driver tidak mengonfigurasi jalur serial: unit systemd menjalankan
`stty` pada `AGENT_SERIAL_DEVICE` dengan `AGENT_SERIAL_SETTINGS` sebelum memulai, sebagai root, sedangkan agennya
sendiri berjalan tanpa hak istimewa.

Berkas yang ditulis receiver atau kamera juga tidak memerlukan kode. `AGENT_SEGMENTS` menyebutkan daftar JSON berisi
pengumpul, masing-masing berupa aliran segmen dan direktori yang diamati (`edge/internal/segments`). Sebuah berkas
diunggah setelah tidak berubah selama 2 menit, dengan rentang waktu dari nama panjang RINEX 3 atau nama pendek RINEX 2,
atau jika tidak ada, dari waktu pengamatan pertama dan terakhir di header. Berkas itu dicatat sebagai terkirim, menurut
nama dan SHA-256, hanya setelah platform menyimpannya; berkas yang ditulis ulang dikirim lagi. Berkas tetap berada di
tempat receiver menulisnya, sehingga terputusnya tautan tidak menghilangkan apa pun.

## Membangun untuk perangkat

Agen dan program Go dibangun sebagai biner statis, tanpa toolchain C:

```sh
make edge-dist     # dist/edge/linux-arm64, linux-armv7, linux-armv6, linux-amd64
GOOS=linux GOARCH=arm GOARM=7 CGO_ENABLED=0 go build ./your/program
```

`make edge-dist` menghapus tabel simbol (`-s -w`) dan tidak menyertakan fitur Tailscale yang tidak dipakai akses jarak
jauh (`EDGE_TAGS`, tag build `ts_omit_*`: Tailscale SSH, Taildrop, Kubernetes, AWS, pengunggahan log, dan lainnya;
`make edge-tags` menampilkannya). Agen linux/arm64 berukuran sekitar 18 MB, bukan 31 MB. Bangun agen Anda sendiri dengan
tag yang sama: `go build -trimpath -tags "$(make -s edge-tags)" -ldflags "-s -w" ./cmd/agent`.

Rust memerlukan pustaka standar untuk target dan linker-nya, misalnya dengan
`rustup target add aarch64-unknown-linux-musl` dan linker silang musl, atau dengan
`cross build --target aarch64-unknown-linux-musl`.

Modul Anda sendiri memerlukan modul kaldera; sampai modul itu diterbitkan, bangunlah di dalam workspace Go repositori
ini.

## Menjalankan di stasiun

- Agen: `deploy/systemd/kaldera-agent.service`. Agen mendengarkan di `/run/kaldera/agent.sock`.
- Untuk akses jarak jauh, siapkan sshd stasiun dengan `deploy/station/prepare-station.sh`: lihat
  [Akses jarak jauh](station-access.md).
- Program Anda, diawasi dan diperbarui oleh agen: lihat [Memasang program](fleet.md#memasang-program). Ini cara yang
  biasa dipakai.
- Program Anda, secara manual: pasang sebagai `/usr/local/bin/<name>` dan jalankan
  `systemctl enable --now kaldera-program@<name>` (`deploy/systemd/kaldera-program@.service`). Unit ini memasukkannya ke
  grup `kaldera-agent`, yang mengizinkannya memakai soket, dan memberinya port serial.

## Cara agen berkomunikasi dengan platform

Semuanya memakai HTTPS dengan JSON, diautentikasi dengan token perangkat milik stasiun (sertifikat perangkat pada
listener LAN kantor). Setiap pembacaan ada di penyangga disk sebelum dikirim dan membawa
`(station_id, channel_id, seq)`, sehingga percobaan ulang tidak pernah disimpan dua kali.

| Apa | Permintaan | Layanan |
|---|---|---|
| Pembacaan, paling banyak 500 per permintaan | `POST /v1/batches` | ingest |
| Berkas (RINEX, gambar diam dan klip kamera): byte berkas beserta tipe dan SHA-256-nya | `POST /v1/segments:upload` | ingest |
| Heartbeat | `POST /v1/stations/{id}/heartbeat` | device |
| Keadaan yang diinginkan | `GET /v1/stations/{id}/desired-state` | device |
| Baris log | `POST /v1/logs/push` | logs |

Jawaban heartbeat memuat versi keadaan yang diinginkan, sehingga agen mengambil keadaan baru pada heartbeat berikutnya,
tanpa menunggu jadwal pengambilan berikutnya. Sebuah perintah tidak pernah seketika: perintah itu menunggu heartbeat
tersebut.

Agen mengompresi isi JSON berukuran 512 byte atau lebih dengan gzip (`Content-Encoding: gzip`), yang paling berarti pada
tautan seluler dan satelit; `AGENT_UPLINK_GZIP=off` mematikannya. Setiap layanan platform menerima isi gzip dan menolak
pengodean lain dengan 415. Batas ukuran isi pada sebuah handler berlaku untuk byte setelah dekompresi, dan hasil
dekompresi tidak boleh melebihi 256 MiB. Gelombang seismik berlaju tinggi tidak melewati agen: data itu tiba sebagai
miniSEED dari gateway kantor ([seismic.md](../seismology/seismic.md)). Uplink berada di balik satu antarmuka
(`edge/internal/uplink`), sehingga mengganti transport tidak menyentuh driver, program, atau penyangga.

## Log stasiun

Jika `AGENT_LOGS_URL` diisi dengan layanan log platform, agen mengirimkan baris log stasiun ke sana; konsol
menampilkannya di aplikasi Log dan di tab Log stasiun. Tanpa itu, tidak ada yang dikirim.

Yang dikirimnya:
- peringatan dan galatnya sendiri;
- peringatan dan galat programnya: baris JSON atau logfmt yang `level`-nya warn atau lebih tinggi, dan baris di stderr
  tanpa tingkat;
- selama administrator meminta log lengkap (tab Log stasiun, paling lama 2 jam): setiap baris pada tingkat yang dipilih
  (info atau debug) dan di atasnya. Baris stdout program tanpa tingkat dianggap info. Agen berhenti pada waktu akhir
  menurut jamnya sendiri, meskipun saat itu platform tidak terjangkau.

Program yang ingin barisnya disaring menurut tingkat sebaiknya menulis JSON (`{"level":"warn","msg":"..."}`) atau logfmt
(`level=warn msg=...`). Berkas lokal `programs/<name>/log` menyimpan semuanya, seperti sebelumnya.

Sebelum sebuah baris meninggalkan stasiun, agen mengganti yang berikut ini dengan `[REDACTED]`:
- `Bearer <token>`;
- `DEVICE_TOKEN` milik stasiun itu sendiri;
- nilai setiap kunci yang namanya mengandung `token`, `password`, `secret`, atau `key` (huruf besar atau kecil), dalam
  JSON (`"api_key": "..."`), logfmt atau URL (`password=...`), dan teks bebas (`secret: ...`).

Ini hanya upaya terbaik: rahasia yang ditulis dalam bentuk lain dikirim apa adanya, sehingga program sebaiknya tidak
mencatat rahasia ke log.

Baris dikelompokkan melalui penyangganya sendiri, sehingga baris yang ditulis selama tautan terputus tiba belakangan
dengan waktunya sendiri. Layanan log menerima baris sebuah stasiun hanya dengan token milik stasiun itu sendiri
(`logs.lines.push`), dan menyimpannya di Loki dengan label `service` (`agent` atau `program:<name>`), `station`, dan
`level`. Permintaan log lengkap (15 menit secara bawaan) adalah bagian dari keadaan yang diinginkan milik stasiun
(`PUT /v1/stations/{id}/desired-state/logs`) beserta waktu akhirnya.

| Variabel | Bawaan | |
| --- | --- | --- |
| `AGENT_LOGS_URL` | kosong | Layanan log, misalnya `https://platform.example/api/logs`. Jika kosong, tidak ada yang dikirim. |
| `AGENT_LOG_RATE` | 60 | Baris per menit, dengan lonjakan paling banyak 200. Baris yang melebihinya dibuang dan jumlahnya dicatat dalam satu baris. |
| `AGENT_LOG_FULL_RATE` | 600 | Baris per menit selama log lengkap diminta. |
| `AGENT_LOG_BUFFER` | 4194304 | Byte baris yang disimpan selama tautan terputus, di `<DATA_DIR>/logbuffer`, terpisah dari penyangga data; yang tertua dibuang lebih dahulu. |

## Mencobanya secara lokal

`make demo` menjalankan agen ST01 dengan soketnya di `.state/demo/st01/agent.sock`:

```sh
cd edge && KALDERA_AGENT_SOCKET=../.state/demo/st01/agent.sock go run ./sdk/go/examples/sensor
cd edge/sdk/rust && KALDERA_AGENT_SOCKET=../../../.state/demo/st01/agent.sock cargo run --example sensor
cd edge/sdk/python && KALDERA_AGENT_SOCKET=../../../.state/demo/st01/agent.sock python3 examples/sensor.py
```

ST01 harus didaftarkan untuk kanal `so2` terlebih dahulu; jika tidak, pembacaannya ditolak.
