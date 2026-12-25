"""Automatic runs: following the main catalogue, an event of a volcano with moment_tensor.enabled whose magnitude
reaches auto_min_magnitude, which has a preferred origin and no moment tensor yet, is queued once per origin."""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from kaldera import PlatformError

from .settings import Tuning
from .store import Run, Store, new_id

LOG = logging.getLogger("momenttensor.follower")
ACTOR = "service:momenttensor"


class Follower:
    """Turns catalogue changes into queued runs."""

    def __init__(
        self,
        client: Any,  # noqa: ANN401 (kaldera.Client)
        store: Store,
        tunings: Callable[[], dict[str, Tuning]],
        wake: Callable[[], None] | None = None,
    ) -> None:
        self.client = client
        self.store = store
        self.tunings = tunings
        self.wake = wake or (lambda: None)
        self.queued = 0

    def tuning(self, ev: dict[str, Any]) -> Tuning | None:
        """The volcano's tuning when automatic runs are on and the event may qualify (main catalogue, not
        deleted, large enough)."""
        if (ev.get("catalogue") or "main") != "main" or ev.get("deleted_at"):
            return None
        t = self.tunings().get(str(ev.get("volcano") or ""))
        if t is None or not t.enabled or not t.models:
            return None
        mag = ev.get("magnitude")
        if mag is None or float(mag) < t.auto_min_magnitude:
            return None
        return t

    def consider(self, ev: dict[str, Any]) -> bool:
        """Queue a run for the event when it qualifies; whether one was queued."""
        if self.tuning(ev) is None:
            return False
        if "origin" not in ev or "moment_tensors" not in ev:
            ev = self.client.get_event(ev["id"])
            if self.tuning(ev) is None:
                return False
        origin = ev.get("origin")
        if not origin or ev.get("moment_tensor") or ev.get("moment_tensors"):
            return False
        origin_id = str(origin.get("id") or "")
        if self.store.has_run(ev["id"], origin_id):
            return False
        now = datetime.now(timezone.utc)
        r = Run(
            new_id(),
            ev["id"],
            "main",
            str(ev["volcano"]),
            ACTOR,
            now,
            {},
            automatic=True,
            origin_id=origin_id,
            updated_at=now,
        )
        self.store.put_run(r)
        self.queued += 1
        LOG.info("event %s: run %s queued (M %s)", ev["id"], r.id, ev.get("magnitude"))
        self.wake()
        return True

    def on_change(self, action: str, ev: dict[str, Any]) -> None:
        """One change from the catalogue's stream."""
        if action == "delete":
            return
        try:
            self.consider(ev)
        except (PlatformError, OSError, ValueError, KeyError) as e:
            LOG.warning("event %s not considered: %s", ev.get("id"), e)

    def backfill(self, start: datetime, end: datetime) -> int:
        """Queue runs for the qualifying events of [start, end)."""
        n = 0
        for vid, t in sorted(self.tunings().items()):
            if not t.enabled:
                continue
            for ev in self.client.list_events(vid, start, end):
                try:
                    n += self.consider(ev)
                except (PlatformError, OSError, ValueError, KeyError) as e:
                    LOG.warning("event %s not considered: %s", ev.get("id"), e)
        return n
