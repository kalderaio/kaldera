//! Against a running Go agent, when KALDERA_TEST_AGENT_SOCKET names its socket; skipped otherwise.

use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use kaldera_edge::{Client, Health, Observation, Segment};

#[test]
fn hands_data_to_a_real_agent() {
    let Some(socket) = std::env::var_os("KALDERA_TEST_AGENT_SOCKET").map(PathBuf::from) else {
        eprintln!("KALDERA_TEST_AGENT_SOCKET not set; skipped");
        return;
    };
    let agent = Client::new(Some(&socket));
    let st = agent.station().expect("station");
    assert!(!st.station_id.is_empty());

    let channel = st
        .channels
        .first()
        .map(|c| c.id.clone())
        .unwrap_or_else(|| "so2".into());
    let now = SystemTime::now();
    let readings: Vec<_> = (0..3)
        .map(|i| {
            Observation::new(
                channel.clone(),
                now + Duration::from_secs(i),
                i as f64 + 0.5,
            )
        })
        .collect();
    assert_eq!(agent.observe(&readings).expect("observe"), 3);

    let unknown = agent.observe(&[Observation::new("no-such-channel", now, 1.0)]);
    if !st.channels.is_empty() {
        let e = unknown.expect_err("an unregistered channel was accepted");
        assert_eq!((e.status, e.retryable), (422, false));
    }

    let seg = Segment {
        sid: format!("FDSN:XX_{}_SP_Y_S_P", st.station_id),
        start: now,
        end: now + Duration::from_secs(60),
        content_type: None,
    };
    agent
        .put_segment(&seg, &b"rust interop file"[..])
        .expect("segment");
    agent
        .report_health(&Health::ok("rust-interop"))
        .expect("health");
    let e = agent
        .report_health(&Health::ok("driver:sim"))
        .expect_err("a program took a driver's name");
    assert!(!e.retryable);
}
