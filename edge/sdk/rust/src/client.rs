use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::http::{self, Body};
use crate::json::{self, Value};
use crate::time::rfc3339;
use crate::{Channel, Error, Health, Observation, Result, Segment, Station};

pub const DEFAULT_SOCKET: &str = "/run/kaldera/agent.sock";
pub const SOCKET_ENV: &str = "KALDERA_AGENT_SOCKET";

/// A client for the local agent. Nothing connects until the first call, so a program can start before the agent.
#[derive(Debug, Clone)]
pub struct Client {
    socket: PathBuf,
    timeout: Duration,
}

impl Client {
    /// `None` uses KALDERA_AGENT_SOCKET, then DEFAULT_SOCKET.
    pub fn new(socket: Option<&Path>) -> Self {
        let socket = socket
            .map(Path::to_path_buf)
            .or_else(|| {
                std::env::var_os(SOCKET_ENV)
                    .filter(|v| !v.is_empty())
                    .map(PathBuf::from)
            })
            .unwrap_or_else(|| PathBuf::from(DEFAULT_SOCKET));
        Client {
            socket,
            timeout: Duration::from_secs(30),
        }
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub fn station(&self) -> Result<Station> {
        let v = self.call("GET", "/v1/station", &[], Body::None)?;
        let s = |k: &str| {
            v.get(k)
                .and_then(Value::str)
                .unwrap_or_default()
                .to_string()
        };
        let channels = v
            .get("channels")
            .map(Value::arr)
            .unwrap_or_default()
            .iter()
            .map(|c| Channel {
                id: c.get("id").and_then(Value::str).unwrap_or_default().into(),
                unit: c
                    .get("unit")
                    .and_then(Value::str)
                    .unwrap_or_default()
                    .into(),
            })
            .collect();
        Ok(Station {
            station_id: s("station_id"),
            agent_version: s("agent_version"),
            channels,
        })
    }

    /// Returns how many readings were stored, once they are on disk. All or nothing: one unknown channel refuses the
    /// whole batch. A reading with a sequence number already used is skipped, not stored twice.
    pub fn observe(&self, obs: &[Observation]) -> Result<usize> {
        if obs.is_empty() {
            return Ok(0);
        }
        let body = encode_observations(obs)?;
        let v = self.call(
            "POST",
            "/v1/observations",
            &[("Content-Type", "application/json")],
            Body::Bytes(body.as_bytes()),
        )?;
        Ok(v.get("accepted").and_then(Value::num).unwrap_or(0.0) as usize)
    }

    /// Returns once the agent holds the file; it is uploaded later and kept until the platform has it.
    pub fn put_segment(&self, seg: &Segment, mut body: impl Read) -> Result<()> {
        let start = rfc3339(seg.start).ok_or_else(|| invalid("segment start before 1970"))?;
        let end = rfc3339(seg.end).ok_or_else(|| invalid("segment end before 1970"))?;
        let ct = seg
            .content_type
            .as_deref()
            .unwrap_or("application/octet-stream");
        let headers = [
            ("X-Segment-Sid", seg.sid.as_str()),
            ("X-Segment-Start", &start),
            ("X-Segment-End", &end),
            ("Content-Type", ct),
        ];
        self.call("POST", "/v1/segments", &headers, Body::Stream(&mut body))
            .map(|_| ())
    }

    pub fn report_health(&self, h: &Health) -> Result<()> {
        let mut b = String::from("{\"component\":");
        json::string(&mut b, &h.component);
        b.push_str(if h.ok {
            ",\"ok\":true"
        } else {
            ",\"ok\":false"
        });
        if !h.detail.is_empty() {
            b.push_str(",\"detail\":");
            json::string(&mut b, &h.detail);
        }
        b.push('}');
        self.call(
            "POST",
            "/v1/health",
            &[("Content-Type", "application/json")],
            Body::Bytes(b.as_bytes()),
        )
        .map(|_| ())
    }

    fn call(
        &self,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        body: Body,
    ) -> Result<Value> {
        let resp = http::request(&self.socket, self.timeout, method, path, headers, body).map_err(
            |e| Error {
                status: 0,
                message: format!("{}: {e}", self.socket.display()),
                retryable: true,
            },
        )?;
        let text = String::from_utf8_lossy(&resp.body);
        let parsed = if text.trim().is_empty() {
            Ok(Value::Null)
        } else {
            json::parse(&text)
        };
        if resp.status >= 300 {
            let v = parsed.unwrap_or(Value::Null);
            return Err(Error {
                status: resp.status,
                message: v
                    .get("error")
                    .and_then(Value::str)
                    .map(str::to_string)
                    .unwrap_or_else(|| text.trim().to_string()),
                retryable: v
                    .get("retryable")
                    .and_then(Value::bool)
                    .unwrap_or(resp.status >= 500 || resp.status == 429),
            });
        }
        parsed.map_err(|e| Error {
            status: resp.status,
            message: format!("unreadable answer: {e}"),
            retryable: false,
        })
    }
}

fn invalid(msg: &str) -> Error {
    Error {
        status: 0,
        message: msg.into(),
        retryable: false,
    }
}

fn encode_observations(obs: &[Observation]) -> Result<String> {
    let mut b = String::with_capacity(obs.len() * 96 + 20);
    b.push_str("{\"observations\":[");
    for (i, o) in obs.iter().enumerate() {
        if !o.value.is_finite() {
            return Err(invalid(&format!(
                "observation {i}: the value must be finite"
            )));
        }
        let t = rfc3339(o.time)
            .ok_or_else(|| invalid(&format!("observation {i}: time before 1970")))?;
        if i > 0 {
            b.push(',');
        }
        b.push_str("{\"channel\":");
        json::string(&mut b, &o.channel);
        b.push_str(&format!(",\"time\":\"{t}\",\"value\":{}", o.value));
        if o.quality != 0 {
            b.push_str(&format!(",\"quality\":{}", o.quality));
        }
        if o.seq != 0 {
            b.push_str(&format!(",\"seq\":{}", o.seq));
        }
        b.push('}');
    }
    b.push_str("]}");
    Ok(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    #[test]
    fn encodes_readings_as_the_agent_expects() {
        let mut o = Observation::new("so\"2", UNIX_EPOCH + Duration::from_millis(1_500), 0.25);
        o.seq = 7;
        let b = encode_observations(&[o]).unwrap();
        assert_eq!(
            b,
            r#"{"observations":[{"channel":"so\"2","time":"1970-01-01T00:00:01.500000000Z","value":0.25,"seq":7}]}"#
        );
        assert!(json::parse(&b).is_ok());
        assert!(encode_observations(&[Observation::new("a", UNIX_EPOCH, f64::NAN)]).is_err());
    }
}
