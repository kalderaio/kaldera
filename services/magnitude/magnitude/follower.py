"""Following the catalogue: which changes to measure, and writing the results back."""

from __future__ import annotations

import logging
import time
from datetime import datetime
from typing import Any

from kaldera import Client, Event, PlatformError
from kaldera.lease import Leader
from kaldera.runtime import AutomaticCatalogues, follow_catalogue
from kaldera.settings import VolcanoSettings
from obspy import Inventory

from .measure import measure

LOG = logging.getLogger("magnitude")


def unmeasured_origin(ev: Event) -> bool:
    """Whether the event's preferred origin has no magnitude of this application yet (a new location, or a
    reviewer's choice of another origin)."""
    oid = ev.get("preferred_origin_id") or ""
    if not oid:
        return False
    return not any(
        m.get("origin_id") == oid and m.get("evaluation_mode") != "manual" for m in ev.get("magnitudes") or []
    ) and not any(
        a.get("origin_id") == oid and a.get("evaluation_mode") != "manual" for a in ev.get("amplitudes") or []
    )


def wanted(action: str, ev: Event) -> bool:
    """Whether a change calls for measuring: a new or changed event, or one whose preferred origin changed to one
    not yet measured on."""
    if action not in ("create", "update", "restore", "locate", "prefer"):
        return False
    if ev.get("deleted_at") or ev["evaluation_status"] == "rejected":
        return False
    if action in ("locate", "prefer"):
        return unmeasured_origin(ev)
    return True


class App:
    """Follows main, and the catalogues that turn measuring on, and measures what changes."""

    def __init__(self, client: Client) -> None:
        self.client = client
        self.volcanoes: dict[str, dict[str, Any]] = {}
        self.inventories: dict[str, Inventory] = {}
        self.inventories_at = time.time()
        self.connected = False
        self.catalogues = AutomaticCatalogues(client, "measure")

    def refresh(self) -> None:
        """Reload the volcanoes' settings and the catalogues, and forget instrument metadata older than an hour."""
        self.load(self.client.volcanoes())
        self.catalogues.refresh()
        if time.time() - self.inventories_at > 3600:
            self.inventories.clear()
            self.inventories_at = time.time()

    def load(self, volcanoes: list[dict[str, Any]]) -> None:
        """Take the volcanoes' settings."""
        self.volcanoes = {v["id"]: v for v in volcanoes}

    def follow_settings(self) -> None:
        """Re-read the volcanoes' settings every 30 to 60 s, so a change applies without a restart."""
        vs = VolcanoSettings(self.client)
        vs.on_change = lambda _change: self.load([{"id": k, **v} for k, v in vs.all().items()])
        vs.start()

    def process(self, ev: Event) -> bool:
        """Measure one event and write the result; a newer version makes this one obsolete."""
        v = self.volcanoes.get(ev["volcano"])
        if v is None:
            return False
        try:
            m = measure(self.client, ev, v, self.inventories)
            self.client.put_measurements(ev["id"], m)
            mags = " ".join(f"{x['type']} {x['value']}" for x in m.get("magnitudes") or [])
            LOG.info("measured %s %s: %d amplitudes %s", ev["id"], ev["type"], len(m["amplitudes"]), mags)
        except PlatformError as e:
            if e.status in (404, 409):
                LOG.info("skipped %s: it changed or was deleted (%s)", ev["id"], e.status)
                return False
            raise
        return True

    def replay(self, start: datetime, end: datetime) -> int:
        """Measure every event in the window again; returns how many were written."""
        self.refresh()
        return sum(
            self.process(ev)
            for cat in self.catalogues.ids
            for vid in self.volcanoes
            for ev in self.client.list_events(vid, start, end, catalogue=cat)
            if wanted("create", ev)
        )

    def catch_up(self, start: datetime, end: datetime) -> None:
        """Reload the settings, then measure the window's events that have no measurements yet, or none on their
        preferred origin. An event that fails is logged and left for the next catch-up, so it holds up no other."""
        self.refresh()
        for cat in self.catalogues.ids:
            for vid in self.volcanoes:
                for ev in self.client.list_events(vid, start, end, catalogue=cat):
                    if (ev.get("measured_at") is None or unmeasured_origin(ev)) and wanted("create", ev):
                        try:
                            self.process(ev)
                        except Exception as e:
                            LOG.warning("not measured %s: %s", ev["id"], e)

    def on_change(self, action: str, ev: Event) -> None:
        """Measure a change that calls for it."""
        if wanted(action, ev) and self.catalogues.follows(ev):
            self.process(ev)

    def set_connected(self, connected: bool) -> None:
        """Record whether the change stream is connected (for /readyz)."""
        self.connected = connected

    def run(self, backfill_hours: float, leader: Leader | None = None) -> None:
        """Forever: catch up, then follow the change stream; reconnect after any failure. With leader, only the
        leading replica measures."""
        self.follow_settings()
        follow_catalogue(
            self.client, self.on_change, self.catch_up, backfill_hours, self.set_connected, catalogue="*", leader=leader
        )
