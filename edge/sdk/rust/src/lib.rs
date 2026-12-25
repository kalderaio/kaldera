//! Hand readings and files to the kaldera station agent from a program on the station.
//!
//! The agent keeps them through power and link loss and uploads them; a call returns once the agent has them on disk.
//! The crate has no dependencies and talks to the agent over its Unix socket (the local API in
//! `contracts/openapi/agent.yaml`).
//!
//! ```no_run
//! use std::time::{Duration, SystemTime};
//! use kaldera_edge::{Batcher, BatcherConfig, Client, Health, Observation};
//!
//! let agent = Client::new(None); // KALDERA_AGENT_SOCKET, else /run/kaldera/agent.sock
//! let batch = Batcher::spawn(agent.clone(), BatcherConfig::default());
//! batch.add(Observation::new("so2", SystemTime::now(), 0.42));
//! agent.report_health(&Health::ok("so2-sensor")).ok();
//! batch.close(Duration::from_secs(5));
//! ```

mod batcher;
mod client;
mod http;
mod json;
mod time;

pub use batcher::{Batcher, BatcherConfig, OnError};
pub use client::{Client, DEFAULT_SOCKET, SOCKET_ENV};

use std::fmt;
use std::time::SystemTime;

/// One reading of a channel the station is registered for.
#[derive(Debug, Clone, PartialEq)]
pub struct Observation {
    pub channel: String,
    pub time: SystemTime,
    pub value: f64,
    /// Bit flags; 0 is good.
    pub quality: u32,
    /// Leave 0 and the agent numbers the reading.
    pub seq: u64,
}

impl Observation {
    pub fn new(channel: impl Into<String>, time: SystemTime, value: f64) -> Self {
        Observation {
            channel: channel.into(),
            time,
            value,
            quality: 0,
            seq: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Channel {
    pub id: String,
    pub unit: String,
}

/// The station the agent runs, and the channels it accepts readings for (empty accepts any).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Station {
    pub station_id: String,
    pub agent_version: String,
    pub channels: Vec<Channel>,
}

/// One file of a segment stream (an image, a spectrum, an instrument's raw file).
#[derive(Debug, Clone)]
pub struct Segment {
    pub sid: String,
    pub start: SystemTime,
    pub end: SystemTime,
    pub content_type: Option<String>,
}

/// A program's own health, sent with the station's heartbeat. Report at least every 2 minutes.
#[derive(Debug, Clone)]
pub struct Health {
    pub component: String,
    pub ok: bool,
    pub detail: String,
}

impl Health {
    pub fn ok(component: impl Into<String>) -> Self {
        Health {
            component: component.into(),
            ok: true,
            detail: String::new(),
        }
    }
    pub fn failing(component: impl Into<String>, detail: impl Into<String>) -> Self {
        Health {
            component: component.into(),
            ok: false,
            detail: detail.into(),
        }
    }
}

/// The agent's refusal, or no agent at all (`status` 0). `retryable` is false when the same request cannot succeed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub status: u16,
    pub message: String,
    pub retryable: bool,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "agent: {}: {}", self.status, self.message)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;
