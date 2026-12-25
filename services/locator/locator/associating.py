"""The associator at work: on the leader, every POLL_S, for each volcano whose picks.associator is on, the unassociated
picks of the last LOOKBACK_S (up to LAG_S ago, so the pickers have stored theirs) are associated, and each group
becomes an automatic event linking its picks by id (merged into an overlapping automatic event, such as the STA/LTA
detector's, by post_automatic). The locator then locates it like any new event."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from kaldera import Client, PlatformError, rfc3339

from .associate import METHOD, APick, Group, TravelTimes, Tuning, associate
from .config import Volcano
from .follower import App, parse_time

LOG = logging.getLogger("locator")
POLL_S = 15.0
LAG_S = 120.0
LOOKBACK_S = 900.0


def station_of(sid: str) -> str:
    """NET_STA of a source identifier."""
    parts = sid.removeprefix("FDSN:").split("_")
    return f"{parts[0]}_{parts[1]}" if len(parts) >= 2 else sid


def to_apicks(picks: list[dict[str, Any]]) -> tuple[list[APick], dict[str, dict[str, Any]]]:
    """The catalogue's picks as the associator takes them, and the originals by id."""
    out, by_id = [], {}
    for p in picks:
        if p.get("phase") not in ("P", "S") or not p.get("id"):
            continue
        out.append(APick(p["id"], station_of(p["sid"]), p["phase"], parse_time(p["time"]).timestamp()))
        by_id[p["id"]] = p
    return out, by_id


def to_event(volcano: str, g: Group, by_id: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """The catalogue's form of an associated group: its picks linked by id, one per stream and phase."""
    seen: set[tuple[str, str]] = set()
    picks = []
    for a in g.picks:
        p = by_id[a.id]
        if (p["sid"], p["phase"]) in seen:
            continue
        seen.add((p["sid"], p["phase"]))
        picks.append(
            {
                k: p[k]
                for k in (
                    "id",
                    "sid",
                    "phase",
                    "time",
                    "uncertainty_s",
                    "probability",
                    "polarity",
                    "onset",
                    "mode",
                    "method",
                )
                if k in p and p[k] is not None
            }
        )
    first = min(g.picks, key=lambda a: a.time)
    last = max(a.time for a in g.picks)
    start = datetime.fromtimestamp(min(first.time, g.t0), timezone.utc)
    return {
        "volcano": volcano,
        "time": rfc3339(start),
        "duration_s": round(max(5.0, last - start.timestamp()) + 10.0, 2),
        "type": "AUTO",
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
        "first_station": by_id[first.id]["sid"],
        "method": METHOD,
        "note": f"associated: {len({a.station for a in g.picks})} stations, "
        f"{sum(a.phase == 'P' for a in g.picks)} P, {sum(a.phase == 'S' for a in g.picks)} S",
        "picks": picks,
    }


class Associating:
    """The associator's loop over the volcanoes that turn it on."""

    def __init__(self, app: App, leads: Callable[[], bool]) -> None:
        self.app = app
        self.client: Client = app.client
        self.leads = leads
        self.tables: dict[str, tuple[Any, TravelTimes]] = {}

    def start(self) -> None:
        """Poll in the background."""
        threading.Thread(target=self.loop, name="associator", daemon=True).start()

    def loop(self) -> None:
        """Every POLL_S while leading."""
        while True:
            if self.leads():
                try:
                    self.poll(datetime.now(timezone.utc))
                except (PlatformError, OSError, ValueError) as e:
                    LOG.warning("associator: %s", e)
            time.sleep(POLL_S)

    def travel_times(self, v: Volcano, tuning: Tuning) -> TravelTimes | None:
        """The volcano's table, rebuilt when its model, stations or grid change."""
        names = sorted(self.app.stations)
        if not names:
            return None
        key = (v.settings, v.model, tuning.grid_km, tuple(names))
        cached = self.tables.get(v.id)
        if cached is None or cached[0] != key:
            model = v.model if v.nonlinloc else None
            cached = (key, TravelTimes(v.settings, self.app.stations, names, tuning.grid_km, model))
            self.tables[v.id] = cached
        return cached[1]

    def poll(self, now: datetime) -> int:
        """Associate each volcano's recent unassociated picks; returns how many events were posted."""
        raw = {v["id"]: v for v in self.client.volcanoes()}
        if not self.app.stations:
            self.app.load_stations()
        posted = 0
        for vid, r in raw.items():
            a = ((r.get("picks") or {}).get("associator")) or {}
            v = self.app.volcanoes.get(vid)
            if not a.get("enabled") or v is None:
                continue
            tuning = Tuning.from_settings(a)
            tt = self.travel_times(v, tuning)
            if tt is None:
                continue
            end = now - timedelta(seconds=LAG_S)
            picks = self.client.list_picks(vid, end - timedelta(seconds=LOOKBACK_S), end, state="unassociated")
            apicks, by_id = to_apicks(picks)
            for g in associate(apicks, tt, tuning):
                body = to_event(vid, g, by_id)
                try:
                    what, ev = self.client.post_automatic(body)
                    posted += 1
                    LOG.info("associated %s %s at %s: %d picks", ev.get("id"), what, body["time"], len(body["picks"]))
                except PlatformError as e:
                    LOG.warning("posting an associated event failed: %s", e)
        return posted
