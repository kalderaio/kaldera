# Kaldera edge SDK for Rust

Hand readings and files to the station agent from a Rust program on the station. The agent keeps them through power
and link loss and uploads them; a call returns once the agent has them on disk. The crate (`kaldera-edge`) has no
dependencies, so it builds offline for any device target.

```rust
use kaldera_edge::{Batcher, BatcherConfig, Client, Health, Observation, Segment};

let agent = Client::new(None); // $KALDERA_AGENT_SOCKET, else /run/kaldera/agent.sock
let batch = Batcher::spawn(agent.clone(), BatcherConfig::default()); // keeps readings in order while the agent restarts
batch.add(Observation::new("so2", SystemTime::now(), 0.42));
agent.put_segment(&Segment { sid: "FDSN:XX_ST01_SP_Y_S_P".into(), start: t0, end: t1, content_type: None }, file)?;
agent.report_health(&Health::ok("so2-sensor"))?; // at least every 2 minutes
batch.close(Duration::from_secs(5));
```

`examples/sensor.rs` is a complete program:
`KALDERA_AGENT_SOCKET=../../../.state/demo/st01/agent.sock cargo run --example sensor`.

The protocol is `contracts/openapi/agent.yaml`; the Go and Python SDKs in `edge/sdk/` do the same things the same
way. Tests: `make edge-rust-check` (fmt, clippy, tests; part of `make check` when cargo is installed).
`tests/real_agent.rs` runs against a real agent when `KALDERA_TEST_AGENT_SOCKET` names its socket.
