"""Following the volcanoes' settings: the events service keeps each volcano's settings (time zone, magnitude,
location, classification, and the tuning of the automatic applications) and serves them at GET /v1/volcanoes.
VolcanoSettings re-reads them every 30 to 60 s and tells the application which volcanoes changed, so a change made
in the console applies without a restart.

Example::

    settings = VolcanoSettings(client, on_change=lambda ch: log.info("settings: %s", ch)).start()
    for vid, v in settings.enabled("rsam").items():
        compute(v["stations"], v["rsam"]["input_channel"])
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .client import Client, PlatformError

__all__ = ["SettingsChange", "VolcanoSettings", "enabled_volcanoes"]

LOG = logging.getLogger("kaldera.settings")


@dataclass(frozen=True)
class SettingsChange:
    """Which volcanoes were added, removed or changed since the last read."""

    added: list[str] = field(default_factory=list)
    removed: list[str] = field(default_factory=list)
    changed: list[str] = field(default_factory=list)

    def __bool__(self) -> bool:
        return bool(self.added or self.removed or self.changed)

    def __str__(self) -> str:
        named = (("added", self.added), ("removed", self.removed), ("changed", self.changed))
        parts = [f"{k} {', '.join(v)}" for k, v in named if v]
        return "; ".join(parts) or "no change"


def _strip(v: dict[str, Any]) -> dict[str, Any]:
    return {k: x for k, x in v.items() if k != "name"}


def enabled_volcanoes(volcanoes: dict[str, dict[str, Any]], app: str) -> dict[str, dict[str, Any]]:
    """The volcanoes whose settings turn the application on ({app: {"enabled": true}})."""
    return {vid: v for vid, v in volcanoes.items() if (v.get(app) or {}).get("enabled")}


class VolcanoSettings:
    """The volcanoes' settings by id, re-read every every_s seconds (30 to 60) in a background thread.

    on_change(change) is called after each read that found a difference, from the reading thread; the first read
    (in start, or the first refresh) reports every volcano as added. A failed read keeps the settings already held.
    """

    def __init__(
        self,
        client: Client,
        on_change: Callable[[SettingsChange], None] | None = None,
        every_s: float = 45.0,
    ) -> None:
        self.client, self.on_change = client, on_change
        self.every_s = min(60.0, max(30.0, every_s))
        self._lock = threading.Lock()
        self._volcanoes: dict[str, dict[str, Any]] = {}
        self.loaded = False

    def refresh(self) -> SettingsChange:
        """Read the settings now; returns (and reports) what changed. Raises PlatformError or OSError on failure."""
        fresh = {v["id"]: _strip(v) for v in self.client.volcanoes()}
        with self._lock:
            old = self._volcanoes
            change = SettingsChange(
                added=sorted(set(fresh) - set(old)),
                removed=sorted(set(old) - set(fresh)),
                changed=sorted(k for k in fresh.keys() & old.keys() if fresh[k] != old[k]),
            )
            self._volcanoes, self.loaded = fresh, True
        if change:
            LOG.info("volcano settings: %s", change)
            if self.on_change is not None:
                self.on_change(change)
        return change

    def start(self) -> VolcanoSettings:
        """Read once (retrying until the events service answers), then keep reading in the background."""
        while True:
            try:
                self.refresh()
                break
            except (PlatformError, OSError, ValueError) as e:
                LOG.warning("volcano settings not read, retrying: %s", e)
                time.sleep(5)
        threading.Thread(target=self._loop, name="volcano-settings", daemon=True).start()
        return self

    def _loop(self) -> None:
        while True:
            time.sleep(self.every_s)
            try:
                self.refresh()
            except (PlatformError, OSError, ValueError) as e:
                LOG.warning("volcano settings not read; keeping the ones held: %s", e)

    def all(self) -> dict[str, dict[str, Any]]:
        """Every volcano's settings by id (a copy)."""
        with self._lock:
            return dict(self._volcanoes)

    def get(self, volcano: str) -> dict[str, Any] | None:
        """One volcano's settings, or None."""
        with self._lock:
            return self._volcanoes.get(volcano)

    def enabled(self, app: str) -> dict[str, dict[str, Any]]:
        """The volcanoes whose settings turn app ("detector", "rsam", ...) on."""
        return enabled_volcanoes(self.all(), app)
