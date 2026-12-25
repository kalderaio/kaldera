"""One detector per volcano whose settings turn detection on, each over the volcano's own stations and channel."""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any

from kaldera.settings import enabled_volcanoes
from obspy import Trace

from .network import Detector, Trigger
from .stalta import Tuning


@dataclass(frozen=True)
class Plan:
    """What a volcano's detector runs on."""

    stations: frozenset[str]  # NET.STA
    channel: str
    min_stations: int
    tuning: Tuning


def plans(volcanoes: dict[str, dict[str, Any]]) -> dict[str, Plan]:
    """The plan of each volcano with the detector on."""
    out = {}
    for vid, v in enabled_volcanoes(volcanoes, "detector").items():
        d = v["detector"]
        out[vid] = Plan(
            frozenset(v.get("stations") or []),
            d.get("channel", "HHZ"),
            int(d.get("min_stations", 3)),
            Tuning.from_settings(d),
        )
    return out


class VolcanoDetectors:
    """Routes each record to the detectors of the volcanoes it belongs to. apply() takes new settings: a volcano
    whose plan changed starts afresh (its filters warm up again), the others keep their state."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.plans: dict[str, Plan] = {}
        self.detectors: dict[str, Detector] = {}
        self.last_data = 0.0

    def apply(self, volcanoes: dict[str, dict[str, Any]]) -> None:
        """Take the volcanoes' settings."""
        new = plans(volcanoes)
        with self.lock:
            for vid, p in new.items():
                if self.plans.get(vid) != p:
                    self.detectors[vid] = Detector(p.min_stations, p.tuning)
            for vid in set(self.detectors) - set(new):
                del self.detectors[vid]
            self.plans = new

    def select(self) -> str:
        """The SeedLink selection (NET_STA:CHA,...) every volcano's detector needs, sorted; empty for none."""
        with self.lock:
            pairs = {(s.replace(".", "_"), p.channel) for p in self.plans.values() for s in p.stations}
        return ",".join(f"{s}:{c}" for s, c in sorted(pairs))

    def take_lone(self) -> list[tuple[str, list[Trigger]]]:
        """(volcano, triggers) that made no network event since the last call."""
        with self.lock:
            return [(vid, lone) for vid, d in self.detectors.items() if (lone := d.take_lone())]

    def feed(self, tr: Trace) -> list[tuple[str, dict[str, Any]]]:
        """Process one record; returns (volcano, event) for the network events that ended."""
        s = tr.stats
        key = f"{s.network}.{s.station}"
        out: list[tuple[str, dict[str, Any]]] = []
        with self.lock:
            for vid, p in self.plans.items():
                if key in p.stations and s.channel == p.channel:
                    det = self.detectors[vid]
                    out += [(vid, ev) for ev in det.feed(tr)]
                    self.last_data = max(self.last_data, det.last_data)
        return out
