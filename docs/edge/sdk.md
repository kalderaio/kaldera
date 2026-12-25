# The edge SDK

The SDKs in `edge/sdk/<language>` do the same things the same way. In Go:

```go
agent := sdk.Dial("") // KALDERA_AGENT_SOCKET, else /run/kaldera/agent.sock

st, _ := agent.Station(ctx)                // station id and the channels it is registered for

batch := &sdk.Batcher{Client: agent}        // groups readings and keeps them while the agent restarts
go batch.Run(ctx)
batch.Add(sdk.Observation{Channel: "so2", Time: time.Now(), Value: 0.42})

agent.PutSegment(ctx, sdk.Segment{SID: "FDSN:XX_ST01_SP_Y_S_P", Start: t0, End: t1}, file) // a whole file
agent.ReportHealth(ctx, sdk.Health{Component: "so2-sensor", OK: true})                  // at least every 2 minutes
```

- **Readings** must be for channels the station is registered for (in the console, under the station). A request
  with an unknown channel is refused whole and is not retryable; the batcher passes it to `OnError`.
- **Files** go to segment streams declared in the inventory (as for GNSS and cameras). The agent keeps them on disk
  until the platform has them; one the platform refuses for good is moved to `spool/rejected/` in the agent's data
  directory and the rest carry on.
- **Health** appears with the station's heartbeat. A program that stops reporting for 2 minutes is shown as failing.
- **Memory** is bounded: while the agent is away the batcher keeps up to `MaxPending` readings (100 000 by default)
  and counts what it had to drop (`Dropped()`).

In Rust the crate has no dependencies, so it builds offline and for any target:

```rust
let agent = Client::new(None);
let batch = Batcher::spawn(agent.clone(), BatcherConfig::default()); // a background thread
batch.add(Observation::new("so2", SystemTime::now(), 0.42));
agent.put_segment(&Segment { sid: "FDSN:XX_ST01_SP_Y_S_P".into(), start: t0, end: t1, content_type: None }, file)?;
agent.report_health(&Health::ok("so2-sensor"))?;
batch.close(Duration::from_secs(5)); // sends what is left
```

In Python, with the standard library only:

```python
agent = Client()
with Batcher(agent) as batch:  # a background thread; sends what is left on exit
    batch.add(Observation("so2", datetime.now(timezone.utc), 0.42))
agent.put_segment(Segment("FDSN:XX_ST01_SP_Y_S_P", t0, t1), open("spectrum.bin", "rb"))
agent.report_health("so2-sensor", ok=True)
```

`edge/sdk/go/examples/sensor`, `edge/sdk/rust/examples/sensor.rs` and `edge/sdk/python/examples/sensor.py` are the
same complete program in each language:
an SO2 sensor read every second, a spectrum file every five minutes, and its health.
