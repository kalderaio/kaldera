<!-- Translated from ../../edge/sdk.md version bfe867cb4268 -->

# SDK edge

SDK di `edge/sdk/<language>` melakukan hal yang sama dengan cara yang sama. Dalam Go:

```go
agent := sdk.Dial("") // KALDERA_AGENT_SOCKET, atau /run/kaldera/agent.sock

st, _ := agent.Station(ctx)                // id stasiun dan kanal yang terdaftar padanya

batch := &sdk.Batcher{Client: agent}        // mengelompokkan pembacaan dan menyimpannya selama agen dimulai ulang
go batch.Run(ctx)
batch.Add(sdk.Observation{Channel: "so2", Time: time.Now(), Value: 0.42})

agent.PutSegment(ctx, sdk.Segment{SID: "FDSN:XX_ST01_SP_Y_S_P", Start: t0, End: t1}, file) // satu berkas utuh
agent.ReportHealth(ctx, sdk.Health{Component: "so2-sensor", OK: true})                  // setidaknya setiap 2 menit
```

- **Pembacaan** harus untuk kanal yang terdaftar pada stasiun tersebut (di konsol, di bawah stasiunnya). Permintaan yang
  memuat kanal tidak dikenal ditolak seluruhnya dan tidak dapat dicoba ulang; batcher meneruskannya ke `OnError`.
- **Berkas** masuk ke aliran segmen yang dideklarasikan di inventaris (seperti untuk GNSS dan kamera). Agen menyimpannya
  di disk sampai platform memilikinya; berkas yang ditolak platform secara permanen dipindahkan ke `spool/rejected/` di
  direktori data agen, dan berkas lainnya tetap diproses.
- **Kesehatan** tampil bersama heartbeat stasiun. Program yang berhenti melapor selama 2 menit ditampilkan sebagai
  gagal.
- **Memori** dibatasi: selama agen tidak tersedia, batcher menyimpan paling banyak `MaxPending` pembacaan (100 000
  secara bawaan) dan menghitung apa yang terpaksa dibuangnya (`Dropped()`).

Dalam Rust, crate-nya tidak memiliki dependensi, sehingga dapat dibangun secara luring dan untuk target apa pun:

```rust
let agent = Client::new(None);
let batch = Batcher::spawn(agent.clone(), BatcherConfig::default()); // thread latar belakang
batch.add(Observation::new("so2", SystemTime::now(), 0.42));
agent.put_segment(&Segment { sid: "FDSN:XX_ST01_SP_Y_S_P".into(), start: t0, end: t1, content_type: None }, file)?;
agent.report_health(&Health::ok("so2-sensor"))?;
batch.close(Duration::from_secs(5)); // mengirim yang tersisa
```

Dalam Python, hanya dengan pustaka standar:

```python
agent = Client()
with Batcher(agent) as batch:  # thread latar belakang; mengirim yang tersisa saat keluar
    batch.add(Observation("so2", datetime.now(timezone.utc), 0.42))
agent.put_segment(Segment("FDSN:XX_ST01_SP_Y_S_P", t0, t1), open("spectrum.bin", "rb"))
agent.report_health("so2-sensor", ok=True)
```

`edge/sdk/go/examples/sensor`, `edge/sdk/rust/examples/sensor.rs`, dan `edge/sdk/python/examples/sensor.py` adalah
program lengkap yang sama dalam setiap bahasa: sensor SO2 yang dibaca setiap detik, berkas spektrum setiap lima menit,
dan kesehatannya.
