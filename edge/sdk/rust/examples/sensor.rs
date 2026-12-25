//! An example program for a station: it reads an SO2 sensor every second, sends a spectrum file every five minutes,
//! and reports its own health, all through the local agent.
//!
//!     KALDERA_AGENT_SOCKET=../../../.state/demo/st01/agent.sock cargo run --example sensor
//!
//! Replace `read_so2` and `spectrum` with the real instrument; the rest is what any station program needs.

use std::time::{Duration, Instant, SystemTime};

use kaldera_edge::{Batcher, BatcherConfig, Client, Health, Observation, Segment};

const CHANNEL: &str = "so2";
const SID: &str = "FDSN:XX_ST01_SP_Y_S_P";

fn main() {
    let agent = Client::new(None);
    let batch = Batcher::spawn(
        agent.clone(),
        BatcherConfig {
            on_error: Some(Box::new(|e, obs| {
                eprintln!("{} readings refused: {e}", obs.len())
            })),
            ..Default::default()
        },
    );
    let (mut next_file, mut next_health) =
        (Instant::now() + Duration::from_secs(300), Instant::now());
    loop {
        let last_err = match read_so2() {
            Ok(v) => {
                batch.add(Observation::new(CHANNEL, SystemTime::now(), v));
                None
            }
            Err(e) => Some(e),
        };
        if Instant::now() >= next_file {
            let end = SystemTime::now();
            let seg = Segment {
                sid: SID.into(),
                start: end - Duration::from_secs(300),
                end,
                content_type: None,
            };
            if let Err(e) = agent.put_segment(&seg, spectrum().as_slice()) {
                eprintln!("spectrum not handed over; the next one follows: {e}");
            }
            next_file += Duration::from_secs(300);
        }
        if Instant::now() >= next_health {
            let h = match (&last_err, batch.dropped()) {
                (Some(e), _) => Health::failing("so2-sensor", e.clone()),
                (None, 0) => Health::ok("so2-sensor"),
                (None, _) => {
                    Health::failing("so2-sensor", "readings dropped while the agent was away")
                }
            };
            let _ = agent.report_health(&h);
            next_health += Duration::from_secs(30);
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

fn read_so2() -> Result<f64, String> {
    let t = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs_f64();
    Ok(0.4 + 0.1 * (t / 60.0).sin())
}

fn spectrum() -> Vec<u8> {
    (0..512)
        .flat_map(|i| ((-((i as f32 - 200.0) / 40.0).powi(2)).exp()).to_le_bytes())
        .collect()
}
