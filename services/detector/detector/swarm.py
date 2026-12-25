"""Noticing a swarm, to suggest the setting that separates its events (split_ratio), and noticing that it is over.

An earthquake begins within a second; a rockfall swells over several. The watch counts sudden onsets that
min_stations stations share within 3 s, whatever the detector makes of them. In the replayed swarm of
scripts/replay there were 50 to 101 an hour, and 0 to 12 in the hours after it.

Two notices per volcano, sent to the alarms service as signals of low severity:
  detector.swarm:<volcano>       split_ratio is off and the last hour had at least RAISE_PER_H shared onsets
  detector.swarm-over:<volcano>  split_ratio is on and no hour of the last day had more than CLEAR_PER_H
Each clears by itself, at once when the setting is changed as it suggests. The counts are in memory: after a restart a
notice is neither cleared before a full hour was watched, nor the end of a swarm suggested before a full day was.
"""

from __future__ import annotations

import logging
import threading
import time
from bisect import bisect_left
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from kaldera import PlatformError

LOG = logging.getLogger("detector")

RAISE_PER_H, CLEAR_PER_H = 20, 10
HOUR_S, DAY_S = 3600.0, 86400.0
SHARED_S = 3.0  # stations this close together share an onset
LATE_S = 30.0  # wait this long for the slowest station's records
EVERY_S, REPEAT_S = 30.0, 600.0
SUGGESTED_RATIO = 5


@dataclass
class SwarmWatch:
    """The sudden onsets min_stations stations shared over the last day."""

    min_stations: int
    waiting: list[tuple[float, str]] = field(default_factory=list)  # (onset, station), not grouped yet
    shared: deque[float] = field(default_factory=deque)
    since: float | None = None  # the first data's time
    now: float = 0.0  # the newest data's time

    def add(self, station: str, onsets: list[float], now: float) -> None:
        """Take the onsets of a record ending at now."""
        if self.since is None:
            self.since = now
        self.now = max(self.now, now)
        self.waiting += [(t, station) for t in onsets]
        self.waiting.sort()
        while self.waiting and self.now - self.waiting[0][0] >= LATE_S:
            first = self.waiting[0][0]
            group = [w for w in self.waiting if w[0] - first <= SHARED_S]
            # One station alone is its own noise, however few stations an event needs.
            if len({s for _, s in group}) >= max(2, self.min_stations):
                self.shared.append(first)
                self.waiting = self.waiting[len(group) :]
            else:
                self.waiting.pop(0)
        while self.shared and self.now - self.shared[0] > DAY_S:
            self.shared.popleft()

    def last_hour(self) -> int:
        """Shared onsets in the last hour."""
        return sum(t > self.now - HOUR_S for t in self.shared)

    def busiest_hour(self) -> int:
        """Most shared onsets in any hour of the last day."""
        ts = list(self.shared)
        return max((bisect_left(ts, t + HOUR_S) - i for i, t in enumerate(ts)), default=0)

    def watched(self, seconds: float) -> bool:
        """Whether data cover this long."""
        return self.since is not None and self.now - self.since >= seconds

    def swarm(self, split: bool) -> bool | None:
        """Whether to suggest turning split_ratio on; None to leave the notice as it is."""
        n = self.last_hour()
        if split:
            return False
        if n >= RAISE_PER_H:
            return True
        return False if n <= CLEAR_PER_H and self.watched(HOUR_S) else None

    def over(self, split: bool) -> bool:
        """Whether to suggest turning split_ratio off."""
        return split and self.watched(DAY_S) and self.busiest_hour() <= CLEAR_PER_H


def notices(volcano: str, name: str, watch: SwarmWatch | None, split: bool) -> list[dict[str, Any]]:
    """A volcano's two notices as signals to raise or clear; without a watch (the detector is off) both clear."""
    swarm = watch.swarm(split) if watch else False
    over = watch.over(split) if watch else False
    about = {
        "severity": "low",
        "source_ref": f"/settings/volcanoes?volcano={volcano}",
        "subject": {"kind": "volcano", "id": volcano, "label": name},
    }
    out: list[dict[str, Any]] = []
    if swarm and watch:
        out.append(
            {
                "key": f"detector.swarm:{volcano}",
                "state": "raise",
                "title": f"{name}: possible earthquake swarm, separate its events"[:200],
                "detail": f"{watch.last_hour()} sudden onsets shared by several stations in the last hour. Events that "
                "start while another still rings are not counted. To count them, set the detector's \"Separate bursts "
                f"from (ratio)\" to {SUGGESTED_RATIO} in the volcano's settings.",
                **about,
            }
        )
    elif swarm is False:
        out.append({"key": f"detector.swarm:{volcano}", "state": "clear"})
    if over:
        out.append(
            {
                "key": f"detector.swarm-over:{volcano}",
                "state": "raise",
                "title": f"{name}: the swarm seems over, stop separating bursts"[:200],
                "detail": f"No hour of the last day had more than {CLEAR_PER_H} sudden onsets shared by several "
                "stations. "
                "Set the detector's \"Separate bursts from (ratio)\" back to 0 in the volcano's settings: it cuts "
                "rockfalls and tremor into pieces.",
                **about,
            }
        )
    else:
        out.append({"key": f"detector.swarm-over:{volcano}", "state": "clear"})
    return out


class Signals(Protocol):
    """The client method the notifier uses."""

    def signal(self, body: dict[str, Any]) -> dict[str, Any] | None:
        """Raise or clear a condition."""


class Notifier:
    """Sends the notices when they change, while this replica leads. A raised one is repeated every REPEAT_S, so the
    alarm list shows it is still seen; a failed one is tried again."""

    def __init__(self, client: Signals, current: Callable[[], list[dict[str, Any]]], leads: Callable[[], bool]) -> None:
        self.client, self.current, self.leads = client, current, leads
        self.sent: dict[str, tuple[str, float]] = {}

    def start(self) -> None:
        """Send in the background, so a slow alarms service does not hold up the detection."""
        threading.Thread(target=self._loop, name="swarm-notices", daemon=True).start()

    def _loop(self) -> None:
        while True:
            time.sleep(EVERY_S)
            self.send(time.monotonic())

    def send(self, now: float) -> None:
        """Send what changed."""
        if not self.leads():
            self.sent.clear()  # another replica speaks now; start over when this one leads
            return
        for body in self.current():
            key, state = body["key"], body["state"]
            before, at = self.sent.get(key, ("", 0.0))
            if before == state and (state == "clear" or now - at < REPEAT_S):
                continue
            try:
                self.client.signal(body)
            except (PlatformError, OSError, ValueError) as e:
                LOG.warning("swarm notice %s not sent: %s", key, e)
                continue
            self.sent[key] = (state, now)
            if state == "raise" and before != state:
                LOG.info("%s", body["title"])
