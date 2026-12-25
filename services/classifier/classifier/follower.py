"""Following the catalogue: which changes to classify, and writing the suggestions back."""

from __future__ import annotations

import logging
import threading
import time
from datetime import datetime
from typing import Any

from kaldera import Client, Event, PlatformError
from kaldera.lease import AlwaysLeader, Leader
from kaldera.runtime import AutomaticCatalogues, follow_catalogue
from kaldera.settings import VolcanoSettings

from .classify import classify
from .features import window
from .model import Models
from .settings import Settings, settings

LOG = logging.getLogger("classifier")


def fingerprint(ev: Event) -> tuple[Any, ...]:
    """What a classification depends on: the event's time, duration and picks."""
    picks = sorted((p["sid"], p["phase"], p["time"]) for p in ev.get("picks") or [])
    return ev["time"], float(ev.get("duration_s") or 0), tuple(picks)


def live(ev: Event) -> bool:
    """Whether an event is one to classify at all."""
    return not ev.get("deleted_at") and ev.get("evaluation_status") != "rejected"


class App:
    """Follows main, and the catalogues that turn classifying on, and classifies events whose time or picks changed.

    Changes are queued until the event's window plus the volcano's lag_s has passed, so its data have reached the
    archive; one worker classifies them in turn, reading each event again first. The volcanoes' settings are re-read
    every 30 to 60 s while following.
    """

    def __init__(self, client: Client) -> None:
        self.client = client
        self.settings: dict[str, Settings] = {}
        self.models = Models()
        self.seen: dict[str, tuple[Any, ...]] = {}
        self.connected = False
        self.pending: dict[str, float] = {}
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.catalogues = AutomaticCatalogues(client, "classify")
        self.leader: Leader = AlwaysLeader()

    def refresh(self) -> None:
        """Reload the volcanoes' settings and the catalogues."""
        self.catalogues.refresh()
        self.load(self.client.volcanoes())

    def load(self, volcanoes: list[dict[str, Any]]) -> None:
        """Take the volcanoes' settings; a volcano whose classification settings are refused is not classified."""
        out = {}
        for v in volcanoes:
            try:
                out[v["id"]] = settings(v)
            except ValueError as e:
                LOG.error("not classifying %s: %s", v["id"], e)
        self.settings = out

    def wanted(self, action: str, ev: Event) -> bool:
        """Whether a change calls for classifying: a new event, or a change to its time or picks."""
        if action not in ("create", "update", "restore") or not live(ev):
            return False
        c = ev.get("classification")
        if c and c.get("based_on_version") == ev["version"]:
            return False
        return action != "update" or self.seen.get(ev["id"]) != fingerprint(ev)

    def process(self, ev: Event, retry: bool = True) -> dict[str, Any] | None:
        """Classify one event and write the suggestion; on a conflict, read it again and retry once."""
        s = self.settings.get(ev["volcano"])
        if s is None:
            return None
        try:
            c = classify(self.client, ev, s, self.models)
        except (OSError, ValueError) as e:
            LOG.warning("could not classify %s: %s", ev["id"], e)
            return None
        self.seen[ev["id"]] = fingerprint(ev)
        if c is None:
            LOG.info("no suggestion for %s: no data, or its class has no type", ev["id"])
            return None
        try:
            self.client.set_classification(ev["id"], **c)
        except PlatformError as e:
            if e.status == 409 and retry:
                fresh = self.client.get_event(ev["id"])
                return self.process(fresh, retry=False) if live(fresh) else None
            if e.status in (404, 409):
                LOG.info("skipped %s: it changed or was deleted (%s)", ev["id"], e.status)
                return None
            if e.status == 400:  # e.g. a mapping to a type code that is not active: a settings error, not a retry
                LOG.error("refused for %s: %s", ev["id"], e)
                return None
            raise
        LOG.info(
            "classified %s %s: %s %.2f (%s)",
            ev["id"],
            ev["type"],
            c["suggested_type"],
            c["confidence"],
            c["signal_class"] or c["model"],
        )
        return c

    def replay(self, start: datetime, end: datetime) -> int:
        """Classify every live event in the window again; returns how many got a suggestion."""
        self.refresh()
        n = 0
        for cat in self.catalogues.ids:
            for vid in self.settings:
                for ev in self.client.list_events(vid, start, end, catalogue=cat):
                    if live(ev) and self.process(ev) is not None:
                        n += 1
        return n

    def defer(self, ev: Event) -> None:
        """Queue an event until its window's data are in."""
        s = self.settings.get(ev["volcano"])
        if s is None:
            return
        due = window(ev, s)[2].timestamp + s.lag_s
        with self.lock:
            self.pending[ev["id"]] = due
        self.wake.set()

    def work(self, now: float) -> float:
        """Classify the queued events that are due; returns when the next one is. A replica that no longer leads
        drops its queue: the new leader queues the same events when it catches up."""
        with self.lock:
            if not self.leader.is_leader():
                self.pending.clear()
                return now + 60
            due = sorted(i for i, t in self.pending.items() if t <= now)
            for i in due:
                del self.pending[i]
            following = min(self.pending.values(), default=now + 60)
        for i in due:
            try:
                ev = self.client.get_event(i)
            except PlatformError as e:
                LOG.info("skipped %s: %s", i, e)
                continue
            if live(ev):
                self.process(ev)
        return following

    def worker(self) -> None:
        """Forever: classify what is due, then wait for the next due time or a new change."""
        while True:
            try:
                following = self.work(time.time())
            except (PlatformError, OSError) as e:
                LOG.warning("will retry: %s", e)
                following = time.time() + 5
            self.wake.wait(max(0.0, min(following - time.time(), 60)))
            self.wake.clear()

    def catch_up(self, start: datetime, end: datetime) -> None:
        """Reload the settings, then queue the window's events that have no classification yet."""
        self.refresh()
        for cat in self.catalogues.ids:
            for vid in self.settings:
                for ev in self.client.list_events(vid, start, end, catalogue=cat):
                    if live(ev) and not ev.get("classification"):
                        self.defer(ev)

    def on_change(self, action: str, ev: Event) -> None:
        """Queue a change that calls for classifying."""
        if self.wanted(action, ev) and self.catalogues.follows(ev):
            self.defer(ev)

    def set_connected(self, connected: bool) -> None:
        """Record whether the change stream is connected (for /readyz)."""
        self.connected = connected

    def run(self, backfill_hours: float, leader: Leader | None = None) -> None:
        """Forever: catch up, then follow the change stream; reconnect after any failure. With leader, only the
        leading replica classifies."""
        if leader is not None:
            self.leader = leader
        vs = VolcanoSettings(self.client)
        vs.on_change = lambda _change: self.load([{"id": k, **v} for k, v in vs.all().items()])
        vs.start()
        threading.Thread(target=self.worker, name="classify", daemon=True).start()
        follow_catalogue(
            self.client, self.on_change, self.catch_up, backfill_hours, self.set_connected, catalogue="*", leader=leader
        )
