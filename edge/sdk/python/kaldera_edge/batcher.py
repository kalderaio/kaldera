"""Groups readings into requests on a background thread and keeps them, in order, while the agent restarts."""

from __future__ import annotations

import threading
import time
from collections import deque
from collections.abc import Callable

from .client import AgentError, Client, Observation

OnError = Callable[[AgentError, list[Observation]], None]


class Batcher:
    """Memory is bounded, because a program on a station must never grow without limit: past max_pending the oldest
    readings are dropped and counted. on_error sees refusals retrying cannot fix (an unknown channel)."""

    def __init__(
        self,
        client: Client,
        max_batch: int = 500,
        interval: float = 1.0,
        max_pending: int = 100_000,
        on_error: OnError | None = None,
    ) -> None:
        self.client = client
        self.max_batch = max(1, max_batch)
        self.interval = interval
        self.max_pending = max(1, max_pending)
        self.on_error = on_error
        self._pending: deque[Observation] = deque()
        self._head = 0  # position of _pending[0] among every reading ever added
        self._dropped = 0
        self._closing = False
        self._cv = threading.Condition()
        self._thread = threading.Thread(target=self._run, name="kaldera-batcher", daemon=True)
        self._thread.start()

    def add(self, *observations: Observation) -> None:
        """Queue readings; they are sent at the next interval, or sooner once a batch is full."""
        with self._cv:
            self._pending.extend(observations)
            while len(self._pending) > self.max_pending:
                self._pending.popleft()
                self._head += 1
                self._dropped += 1
            if len(self._pending) >= self.max_batch:
                self._cv.notify()

    @property
    def pending(self) -> int:
        """Readings not yet stored by the agent."""
        with self._cv:
            return len(self._pending)

    @property
    def dropped(self) -> int:
        """Readings discarded because the agent was away too long."""
        with self._cv:
            return self._dropped

    def close(self, grace: float = 5.0) -> None:
        """Stop the thread after trying, for at most grace seconds, to send what is left."""
        with self._cv:
            self._closing = True
            self._cv.notify()
        self._thread.join()
        deadline = time.monotonic() + grace
        while self.pending and time.monotonic() < deadline:
            if not self._flush():
                time.sleep(0.1)

    def __enter__(self) -> Batcher:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def _run(self) -> None:
        wait = 0.0
        while True:

            def ready(backing_off: bool = wait > 0) -> bool:
                return self._closing or (not backing_off and len(self._pending) >= self.max_batch)

            with self._cv:
                self._cv.wait_for(ready, timeout=self.interval + wait)
                if self._closing:
                    return
            while True:
                if not self._flush():
                    wait = min(max(2 * wait, 0.25), 30.0)
                    break
                wait = 0.0
                if self.pending < self.max_batch:
                    break

    def _flush(self) -> bool:
        """Send one batch; False when it should be tried again later (it stays at the front)."""
        with self._cv:
            n = min(len(self._pending), self.max_batch)
            batch = [self._pending[i] for i in range(n)]
            sent_end = self._head + n
        if not batch:
            return True
        error: AgentError | None = None
        try:
            self.client.observe(batch)
        except AgentError as e:
            if e.retryable:
                return False
            error = e
        with self._cv:
            done = min(max(0, sent_end - self._head), len(self._pending))
            for _ in range(done):
                self._pending.popleft()
            self._head += done
        if error and self.on_error:
            self.on_error(error, batch)
        return True
