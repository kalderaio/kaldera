"""Following the catalogue: each event of a volcano with similarity on is processed once it is located, again
when its picks or origin change, and forgotten when deleted. At start the lookback window is caught up; a volcano
turned on, or whose window or pairing settings change, has its lookback window processed again; a changed threshold
rebuilds its families from the stored pairs."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from kaldera import PlatformError

from .multiplets import Multiplets
from .settings import Tuning
from .store import Store

LOG = logging.getLogger("similarity.follower")
REPROCESS = ("locate", "update", "restore")


class Follower:
    """Turns catalogue changes and settings changes into processing."""

    def __init__(
        self,
        client: Any,  # noqa: ANN401 (kaldera.Client)
        store: Store,
        multiplets: Multiplets,
        tunings: Callable[[], dict[str, Tuning]],
    ) -> None:
        self.client = client
        self.store = store
        self.multiplets = multiplets
        self.tunings = tunings
        self._seen: dict[str, tuple[str, float]] = {}
        self.processed = 0
        self.last_error = ""

    def wants(self, ev: dict[str, Any]) -> Tuning | None:
        """The volcano's tuning when its similarity is on and the event is located in main."""
        if (ev.get("catalogue") or "main") != "main" or not ev.get("origin"):
            return None
        t = self.tunings().get(ev.get("volcano") or "")
        return t if t is not None and t.enabled else None

    def on_change(self, action: str, ev: dict[str, Any]) -> None:
        """One change from the catalogue's stream."""
        try:
            if action == "delete":
                row = self.store.event(ev["id"])
                if row is not None:
                    self.store.delete_event(row.id)
                    t = self.tunings().get(row.volcano)
                    if t is not None:
                        with self.multiplets.lock(t.volcano):
                            self.multiplets.recluster(t)
                return
            t = self.wants(ev)
            if t is None:
                return
            row = self.store.event(ev["id"])
            if action == "measure" and row is not None:
                self.store.set_magnitude(row.id, ev.get("magnitude"))
                return
            stale = row is None or row.signature != t.signature
            if stale or (action in REPROCESS and int(ev.get("version") or 0) > row.version):  # type: ignore[union-attr]
                full = ev if "picks" in ev else self.client.get_event(ev["id"])
                out = self.multiplets.process(full, t)
                self.processed += 1
                LOG.info(
                    "event %s: %d windows, %d pairs, family %s%s",
                    out.event,
                    out.windows,
                    out.pairs,
                    out.family or "-",
                    f" ({out.skipped})" if out.skipped else "",
                )
        except (PlatformError, OSError, ValueError) as e:
            self.last_error = str(e)
            LOG.warning("event %s not processed: %s", ev.get("id"), e)

    def backfill(self, start: datetime, end: datetime, volcano: str | None = None, force: bool = False) -> int:
        """Process the located events of [start, end) not processed with the current settings (every one with
        force)."""
        n = 0
        for vid, t in sorted(self.tunings().items()):
            if not t.enabled or (volcano and vid != volcano):
                continue
            events = self.client.list_events(vid, start, end)
            have = {e.id: e for e in self.store.events(vid, start - timedelta(days=1), end + timedelta(days=1))}
            for ev in sorted(events, key=lambda e: e["time"]):
                if not ev.get("origin") and "origin" in ev:
                    continue
                row = have.get(ev["id"])
                fresh = row is not None and row.signature == t.signature and row.version >= int(ev.get("version") or 0)
                if fresh and not force:
                    continue
                full = ev if "picks" in ev and "origin" in ev else self.client.get_event(ev["id"])
                if not full.get("origin"):
                    continue
                try:
                    self.multiplets.process(full, t)
                    n += 1
                except (PlatformError, OSError, ValueError) as e:
                    LOG.warning("event %s not processed: %s", ev["id"], e)
        if n:
            LOG.info("caught up: %d events processed", n)
        return n

    def settings_changed(self, before: dict[str, Tuning], after: dict[str, Tuning]) -> None:
        """Reprocess or rebuild what a settings change affects, in the background."""
        for vid, t in after.items():
            old = before.get(vid)
            if not t.enabled:
                continue
            redo = (
                old is None
                or not old.enabled
                or (old.signature, old.lookback_days, old.max_lag_s, old.min_stations)
                != (t.signature, t.lookback_days, t.max_lag_s, t.min_stations)
            )
            if redo:
                now = datetime.now(timezone.utc)
                threading.Thread(
                    target=self._safe_backfill,
                    args=(now - timedelta(days=t.lookback_days), now + timedelta(hours=1), vid, old is not None),
                    name=f"reprocess-{vid}",
                    daemon=True,
                ).start()
            elif old is not None and old.cc_threshold != t.cc_threshold:
                with self.multiplets.lock(vid):
                    self.multiplets.recluster(t)

    def _safe_backfill(self, start: datetime, end: datetime, volcano: str, force: bool) -> None:
        try:
            self.backfill(start, end, volcano, force=force)
        except (PlatformError, OSError, ValueError) as e:
            LOG.warning("%s: reprocessing failed: %s", volcano, e)
