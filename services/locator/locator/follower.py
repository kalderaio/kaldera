"""Following the catalogue: which changes to locate, the stations' positions, and writing origins back."""

from __future__ import annotations

import logging
import time
from datetime import datetime
from typing import Any

from kaldera import Client, Event, PlatformError
from kaldera.runtime import AutomaticCatalogues
from kaldera.settings import VolcanoSettings

from .config import Volcano, data_dir, from_volcano
from .geometry import Station
from .locate import METHOD, Pick, locate
from .nonlinloc import Locator, ToolError

LOG = logging.getLogger("locator")
MAX_FAILURES = 3  # consecutive NonLinLoc failures before /readyz reports not ready


def wanted(action: str, ev: Event) -> bool:
    """Whether a change calls for locating: a new or changed event that is not deleted or rejected."""
    return (
        action in ("create", "update", "restore") and not ev.get("deleted_at") and ev["evaluation_status"] != "rejected"
    )


def parse_time(s: str) -> datetime:
    """An RFC 3339 time from the API."""
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def picks_of(ev: Event) -> list[Pick]:
    """An event's P and S picks, by station (NET_STA)."""
    out = []
    for p in ev.get("picks") or []:
        parts = p["sid"].removeprefix("FDSN:").split("_")
        if len(parts) < 2:
            continue
        out.append(
            Pick(
                station=f"{parts[0]}_{parts[1]}",
                sid=p["sid"],
                phase=p["phase"],
                time=parse_time(p["time"]),
                sigma=p.get("uncertainty_s"),
            )
        )
    return out


def method_of(v: Volcano) -> str:
    """The method the volcano's events are located with."""
    return f"nonlinloc-{v.model.tag}" if v.nonlinloc and v.model else METHOD


def has_method(ev: Event, method: str) -> bool:
    """Whether the event already has an origin of this method."""
    origins = ev.get("origins") or ([ev["origin"]] if ev.get("origin") else [])
    return any(o.get("method") == method for o in origins)


def located_now(ev: Event, method: str, stations: set[str]) -> bool:
    """Whether the event's newest origin of this method used exactly its current P and S picks on known stations:
    every origin is kept, so a change that left the picks alone (a new type, a note) is not located again."""
    mine = [o for o in ev.get("origins") or [] if o.get("method") == method]
    if not mine:
        return False
    newest = max(mine, key=lambda o: o.get("created_at") or "")
    used = {a.get("pick_id") for a in newest.get("arrivals") or []}
    current = {
        p.get("id")
        for p in ev.get("picks") or []
        if p.get("phase") in ("P", "S") and "_".join(p["sid"].removeprefix("FDSN:").split("_")[:2]) in stations
    }
    return None not in used and used == current


class App:
    """Follows main, and the catalogues that turn locating on, and locates what changes."""

    def __init__(self, client: Client) -> None:
        self.client = client
        self.volcanoes: dict[str, Volcano] = {}
        self.stations: dict[str, Station] = {}
        self.stations_at = 0.0
        self.connected = False
        self.failures = 0
        self._nll: Locator | None = None
        self.catalogues = AutomaticCatalogues(client, "locate")

    def ready(self) -> bool:
        """Connected to the change stream, and NonLinLoc not failing."""
        return self.connected and self.failures < MAX_FAILURES

    @property
    def nll(self) -> Locator:
        """NonLinLoc, its grids cached under $LOCATOR_DATA/grids."""
        if self._nll is None:
            self._nll = Locator(data_dir() / "grids")
        return self._nll

    def refresh(self) -> None:
        """Reload the volcanoes' settings and the catalogues, and the stations' positions when older than an hour."""
        self.catalogues.refresh()
        self.load(self.client.volcanoes())
        if time.time() - self.stations_at > 3600 or not self.stations:
            self.load_stations()

    def load(self, volcanoes: list[dict[str, Any]]) -> None:
        """Take the volcanoes' location settings; a volcano whose settings are unusable is not located."""
        out = {}
        for raw in volcanoes:
            try:
                v = from_volcano(raw)
            except (ValueError, KeyError, TypeError) as e:
                LOG.error("volcano %s: unusable location settings: %s", raw.get("id"), e)
                continue
            if v is not None:
                out[v.id] = v
        self.volcanoes = out

    def follow_settings(self) -> None:
        """Re-read the volcanoes' settings every 30 to 60 s, so a change applies without a restart."""
        vs = VolcanoSettings(self.client)
        vs.on_change = lambda _change: self.load([{"id": k, **v} for k, v in vs.all().items()])
        vs.start()

    def load_stations(self) -> None:
        """Read the stations' positions."""
        inv = self.client.get_stations(level="station")
        self.stations = {
            f"{n.code}_{s.code}": Station(f"{n.code}_{s.code}", s.latitude, s.longitude, s.elevation)
            for n in inv
            for s in n
        }
        self.stations_at = time.time()

    def compute(self, ev: Event, v: Volcano) -> dict[str, Any] | None:
        """The location of one event by the volcano's method (None when it cannot be located). A NonLinLoc failure is
        logged and counted, and the event is not located by another method."""
        picks = picks_of(ev)
        if not v.nonlinloc:
            return locate(picks, self.stations, v.settings)
        try:
            out = self.nll.locate(picks, self.stations, v)
        except ToolError as e:
            self.failures += 1
            LOG.error("NonLinLoc failed for %s (%d in a row): %s", ev["id"], self.failures, e)
            return None
        self.failures = 0
        return out

    def process(self, ev: Event, again: bool = False) -> dict[str, Any] | None:
        """Locate one event and write the origin (a new one, kept with the earlier ones); returns what was written, or
        None. An event already located from its current picks is located again only with again."""
        v = self.volcanoes.get(ev["volcano"])
        if v is None:
            return None
        if not again and located_now(ev, method_of(v), set(self.stations)):
            return None
        loc = self.compute(ev, v)
        if loc is None:
            return None
        loc["based_on_version"] = ev["version"]
        try:
            self.client.put_origin(ev["id"], loc)
            o = loc["origin"]
            LOG.info(
                "located %s %s (%s): %.4f %.4f, %.2f km deep, rms %.3f s, %d phases",
                ev["id"],
                ev["type"],
                o["method"],
                o["latitude"],
                o["longitude"],
                o["depth_km"],
                o["rms_s"],
                o["used_phase_count"],
            )
        except PlatformError as e:
            if e.status in (404, 409):
                LOG.info("skipped %s: it changed or was deleted (%s)", ev["id"], e.status)
                return None
            raise
        return loc

    def locate_window(
        self, vid: str, start: datetime, end: datetime, again: bool = False, catalogue: str = "main"
    ) -> tuple[int, int]:
        """Locate a volcano's events in [start, end) that lack an origin of its method (every one with again).
        Returns how many were tried and located."""
        v = self.volcanoes[vid]
        method = method_of(v)
        tried = done = 0
        for ev in self.client.list_events(vid, start, end, catalogue=catalogue):
            if wanted("create", ev) and (again or not has_method(ev, method)):
                tried += 1
                done += self.process(ev, again) is not None
        return tried, done

    def catch_up(self, start: datetime, end: datetime) -> None:
        """Reload the settings, then locate the window's events that have no origin of their volcano's method."""
        self.refresh()
        for cat in self.catalogues.ids:
            for vid in self.volcanoes:
                self.locate_window(vid, start, end, catalogue=cat)

    def on_change(self, action: str, ev: Event) -> None:
        """Locate a change that calls for it (its own "locate" writes do not)."""
        if wanted(action, ev) and self.catalogues.follows(ev):
            self.process(ev)

    def set_connected(self, connected: bool) -> None:
        """Record whether the change stream is connected (for /readyz)."""
        self.connected = connected
