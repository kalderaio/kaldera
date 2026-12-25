use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime};

use kaldera_edge::{Batcher, BatcherConfig, Client, Health, Observation, Segment};

type Headers = Vec<(String, String)>;

#[derive(Default)]
struct Seen {
    observations: Vec<String>,
    segment: Option<(Headers, Vec<u8>)>,
    health: Vec<String>,
}

struct FakeAgent {
    socket: PathBuf,
    seen: Arc<Mutex<Seen>>,
    down: Arc<AtomicBool>,
}

impl FakeAgent {
    fn start() -> FakeAgent {
        let dir = std::env::temp_dir().join(
            format!("kal-{}-{:?}", std::process::id(), thread::current().id())
                .replace(['(', ')'], ""),
        );
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("a.sock");
        let _ = std::fs::remove_file(&socket);
        let listener = UnixListener::bind(&socket).unwrap();
        let seen = Arc::new(Mutex::new(Seen::default()));
        let down = Arc::new(AtomicBool::new(false));
        let (s, d) = (Arc::clone(&seen), Arc::clone(&down));
        thread::spawn(move || {
            for conn in listener.incoming().flatten() {
                serve(conn, &s, &d);
            }
        });
        FakeAgent { socket, seen, down }
    }

    fn client(&self) -> Client {
        Client::new(Some(&self.socket)).with_timeout(Duration::from_secs(5))
    }
}

fn serve(conn: UnixStream, seen: &Mutex<Seen>, down: &AtomicBool) {
    let mut r = BufReader::new(conn.try_clone().unwrap());
    let mut line = String::new();
    r.read_line(&mut line).unwrap();
    let mut parts = line.split_whitespace();
    let (method, path) = (
        parts.next().unwrap_or("").to_string(),
        parts.next().unwrap_or("").to_string(),
    );
    let mut headers = Vec::new();
    let (mut length, mut chunked) = (0usize, false);
    loop {
        line.clear();
        r.read_line(&mut line).unwrap();
        let l = line.trim_end().to_string();
        if l.is_empty() {
            break;
        }
        let (k, v) = l.split_once(':').unwrap();
        let (k, v) = (k.to_ascii_lowercase(), v.trim().to_string());
        if k == "content-length" {
            length = v.parse().unwrap();
        }
        if k == "transfer-encoding" {
            chunked = v == "chunked";
        }
        headers.push((k, v));
    }
    let mut body = Vec::new();
    if chunked {
        loop {
            line.clear();
            r.read_line(&mut line).unwrap();
            let n = usize::from_str_radix(line.trim(), 16).unwrap();
            if n == 0 {
                r.read_line(&mut line).unwrap();
                break;
            }
            let mut chunk = vec![0; n];
            r.read_exact(&mut chunk).unwrap();
            body.extend_from_slice(&chunk);
            r.read_line(&mut line).unwrap();
        }
    } else {
        body.resize(length, 0);
        r.read_exact(&mut body).unwrap();
    }
    let text = String::from_utf8_lossy(&body).to_string();
    let (status, answer) = match (method.as_str(), path.as_str()) {
        _ if down.load(Ordering::SeqCst) => (503, r#"{"error":"restarting","retryable":true}"#.to_string()),
        ("GET", "/v1/station") => (200, r#"{"station_id":"ST09","agent_version":"0.1.0","channels":[{"id":"so2","unit":"ppm"}]}"#.into()),
        ("POST", "/v1/observations") if text.contains("\"nope\"") => (422, r#"{"error":"not registered for nope","retryable":false}"#.into()),
        ("POST", "/v1/observations") => {
            let n = text.matches("\"channel\"").count();
            seen.lock().unwrap().observations.push(text);
            (200, format!(r#"{{"accepted":{n}}}"#))
        }
        ("POST", "/v1/segments") => {
            seen.lock().unwrap().segment = Some((headers, body));
            (202, r#"{"status":"queued"}"#.into())
        }
        ("POST", "/v1/health") => {
            seen.lock().unwrap().health.push(text);
            (204, String::new())
        }
        _ => (404, "not found".into()),
    };
    let mut w = conn;
    let _ = write!(w, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{answer}", answer.len());
}

#[test]
fn client_talks_to_the_agent() {
    let agent = FakeAgent::start();
    let c = agent.client();
    let st = c.station().unwrap();
    assert_eq!(st.station_id, "ST09");
    assert_eq!(st.channels[0].unit, "ppm");

    assert_eq!(
        c.observe(&[
            Observation::new("so2", SystemTime::now(), 0.4),
            Observation::new("so2", SystemTime::now(), 0.5)
        ])
        .unwrap(),
        2
    );
    let e = c
        .observe(&[Observation::new("nope", SystemTime::now(), 1.0)])
        .unwrap_err();
    assert_eq!((e.status, e.retryable), (422, false));
    assert!(e.message.contains("nope"));

    let data: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
    let t0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_795_947_300);
    let seg = Segment {
        sid: "FDSN:XX_ST09_SP_Y_S_P".into(),
        start: t0,
        end: t0 + Duration::from_secs(300),
        content_type: None,
    };
    c.put_segment(&seg, data.as_slice()).unwrap();
    let (headers, body) = agent.seen.lock().unwrap().segment.clone().unwrap();
    assert_eq!(body, data, "the file arrived changed");
    let h = |k: &str| {
        headers
            .iter()
            .find(|(n, _)| n == k)
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    };
    assert_eq!(h("x-segment-start"), "2026-11-29T10:15:00.000000000Z");
    assert_eq!(h("x-segment-sid"), "FDSN:XX_ST09_SP_Y_S_P");

    c.report_health(&Health::failing("so2-sensor", "no answer on /dev/ttyUSB0"))
        .unwrap();
    assert!(agent.seen.lock().unwrap().health[0].contains(r#""ok":false"#));

    agent.down.store(true, Ordering::SeqCst);
    assert!(c.station().unwrap_err().retryable);
    let gone = Client::new(Some(std::path::Path::new(
        "/tmp/no-such-kaldera-agent.sock",
    )))
    .station()
    .unwrap_err();
    assert_eq!((gone.status, gone.retryable), (0, true));
}

#[test]
fn batcher_keeps_readings_in_order_while_the_agent_is_away() {
    let agent = FakeAgent::start();
    agent.down.store(true, Ordering::SeqCst);
    let b = Batcher::spawn(
        agent.client(),
        BatcherConfig {
            max_batch: 3,
            interval: Duration::from_millis(20),
            ..Default::default()
        },
    );
    for i in 0..7 {
        b.add(Observation::new("so2", SystemTime::now(), i as f64));
    }
    thread::sleep(Duration::from_millis(200));
    assert_eq!(b.pending(), 7);
    agent.down.store(false, Ordering::SeqCst);
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while b.pending() > 0 && std::time::Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
    b.close(Duration::from_secs(2));
    let sent = agent.seen.lock().unwrap().observations.join("");
    let values: Vec<&str> = sent
        .split("\"value\":")
        .skip(1)
        .map(|s| s.split([',', '}']).next().unwrap())
        .collect();
    assert_eq!(values, ["0", "1", "2", "3", "4", "5", "6"]);
}

#[test]
fn batcher_bounds_memory_and_reports_what_cannot_be_sent() {
    let agent = FakeAgent::start();
    agent.down.store(true, Ordering::SeqCst);
    let b = Batcher::spawn(
        agent.client(),
        BatcherConfig {
            max_pending: 5,
            interval: Duration::from_secs(60),
            ..Default::default()
        },
    );
    for i in 0..8 {
        b.add(Observation::new("so2", SystemTime::now(), i as f64));
    }
    assert_eq!((b.pending(), b.dropped()), (5, 3));
    b.close(Duration::ZERO);

    agent.down.store(false, Ordering::SeqCst);
    let refused = Arc::new(Mutex::new(0usize));
    let r = Arc::clone(&refused);
    let b = Batcher::spawn(
        agent.client(),
        BatcherConfig {
            interval: Duration::from_millis(10),
            on_error: Some(Box::new(move |_, obs| *r.lock().unwrap() += obs.len())),
            ..Default::default()
        },
    );
    b.add(Observation::new("nope", SystemTime::now(), 1.0));
    b.close(Duration::from_secs(2));
    assert_eq!((*refused.lock().unwrap(), b.pending()), (1, 0));
}
