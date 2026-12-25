use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::{Client, Error, Observation};

/// Called with a refusal retrying cannot fix and the readings it refused.
pub type OnError = Box<dyn Fn(&Error, &[Observation]) + Send + Sync>;

pub struct BatcherConfig {
    pub max_batch: usize,
    pub interval: Duration,
    /// Readings kept while the agent is away; past this the oldest are dropped and counted.
    pub max_pending: usize,
    /// Sees refusals that retrying cannot fix (an unknown channel); those readings are dropped.
    pub on_error: Option<OnError>,
}

impl Default for BatcherConfig {
    fn default() -> Self {
        BatcherConfig {
            max_batch: 500,
            interval: Duration::from_secs(1),
            max_pending: 100_000,
            on_error: None,
        }
    }
}

struct State {
    pending: VecDeque<Observation>,
    head: u64, // position of pending[0] among every reading ever added
    dropped: u64,
    closing: bool,
}

struct Inner {
    client: Client,
    cfg: BatcherConfig,
    state: Mutex<State>,
    wake: Condvar,
}

/// Groups readings into requests on a background thread and keeps them, in order, while the agent restarts. Memory
/// is bounded, because a program on a station must never grow without limit.
pub struct Batcher {
    inner: Arc<Inner>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl Batcher {
    pub fn spawn(client: Client, cfg: BatcherConfig) -> Batcher {
        let inner = Arc::new(Inner {
            client,
            cfg: BatcherConfig {
                max_batch: cfg.max_batch.max(1),
                max_pending: cfg.max_pending.max(1),
                ..cfg
            },
            state: Mutex::new(State {
                pending: VecDeque::new(),
                head: 0,
                dropped: 0,
                closing: false,
            }),
            wake: Condvar::new(),
        });
        let worker = Arc::clone(&inner);
        let thread = thread::Builder::new()
            .name("kaldera-batcher".into())
            .spawn(move || worker.run())
            .expect("spawn batcher thread");
        Batcher {
            inner,
            thread: Mutex::new(Some(thread)),
        }
    }

    pub fn add(&self, o: Observation) {
        let mut st = self.inner.state.lock().unwrap();
        st.pending.push_back(o);
        while st.pending.len() > self.inner.cfg.max_pending {
            st.pending.pop_front();
            st.head += 1;
            st.dropped += 1;
        }
        if st.pending.len() >= self.inner.cfg.max_batch {
            self.inner.wake.notify_one();
        }
    }

    pub fn pending(&self) -> usize {
        self.inner.state.lock().unwrap().pending.len()
    }

    /// How many readings were discarded because the agent was away too long.
    pub fn dropped(&self) -> u64 {
        self.inner.state.lock().unwrap().dropped
    }

    /// Stops the thread after trying, for at most `grace`, to send what is left.
    pub fn close(&self, grace: Duration) {
        self.inner.state.lock().unwrap().closing = true;
        self.inner.wake.notify_one();
        let deadline = Instant::now() + grace;
        while self.pending() > 0 && Instant::now() < deadline {
            if self.inner.flush().is_err() {
                thread::sleep(Duration::from_millis(100));
            }
        }
        if let Some(t) = self.thread.lock().unwrap().take() {
            let _ = t.join();
        }
    }
}

impl Drop for Batcher {
    fn drop(&mut self) {
        if self.thread.lock().map(|t| t.is_some()).unwrap_or(false) {
            self.close(Duration::from_secs(5));
        }
    }
}

impl Inner {
    fn run(&self) {
        let mut wait = Duration::ZERO;
        loop {
            {
                let st = self.state.lock().unwrap();
                let due = self.cfg.interval + wait;
                let (st, _) = self
                    .wake
                    .wait_timeout_while(st, due, |s| {
                        !s.closing
                            && (wait > Duration::ZERO || s.pending.len() < self.cfg.max_batch)
                    })
                    .unwrap();
                if st.closing {
                    return;
                }
            }
            loop {
                match self.flush() {
                    Err(_) => {
                        wait =
                            (wait * 2).clamp(Duration::from_millis(250), Duration::from_secs(30));
                        break;
                    }
                    Ok(()) => {
                        wait = Duration::ZERO;
                        if self.state.lock().unwrap().pending.len() < self.cfg.max_batch {
                            break;
                        }
                    }
                }
            }
        }
    }

    /// Sends one batch. A retryable failure leaves it at the front for the next attempt.
    fn flush(&self) -> Result<(), Error> {
        let (batch, sent_end) = {
            let st = self.state.lock().unwrap();
            let n = st.pending.len().min(self.cfg.max_batch);
            (
                st.pending.iter().take(n).cloned().collect::<Vec<_>>(),
                st.head + n as u64,
            )
        };
        if batch.is_empty() {
            return Ok(());
        }
        let result = self.client.observe(&batch);
        if let Err(e) = &result {
            if e.retryable {
                return Err(e.clone());
            }
        }
        {
            let mut st = self.state.lock().unwrap();
            if sent_end > st.head {
                let done = ((sent_end - st.head) as usize).min(st.pending.len());
                st.pending.drain(..done);
                st.head += done as u64;
            }
        }
        if let (Err(e), Some(f)) = (&result, &self.cfg.on_error) {
            f(e, &batch);
        }
        Ok(())
    }
}
