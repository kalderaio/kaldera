"""One picker per volcano whose settings turn the ML picker on, each over the volcano's own stations and channels.
The model is shared."""

from __future__ import annotations

import fnmatch
import threading
from dataclasses import dataclass
from typing import Any

from kaldera.settings import enabled_volcanoes
from obspy import Trace

from .model import Model, Pick
from .picker import Picker


@dataclass(frozen=True)
class Plan:
    """What a volcano's picker runs on."""

    stations: frozenset[str]  # NET.STA
    channels: str  # a three-character pattern, e.g. HH?
    min_stations: int
    associate: bool = False  # the catalogue's associator makes the events: the picker only stores picks


def plans(volcanoes: dict[str, dict[str, Any]]) -> dict[str, Plan]:
    """The plan of each volcano with the ML picker on."""
    out = {}
    for vid, v in enabled_volcanoes(volcanoes, "mlpicker").items():
        m = v["mlpicker"]
        assoc = bool(((v.get("picks") or {}).get("associator") or {}).get("enabled"))
        out[vid] = Plan(
            frozenset(v.get("stations") or []), m.get("channels", "HH?"), int(m.get("min_stations", 3)), assoc
        )
    return out


class VolcanoPickers:
    """Routes each record to the pickers of the volcanoes it belongs to; apply() takes new settings, and a volcano
    whose plan changed starts with empty buffers."""

    def __init__(self, model: Model) -> None:
        self.model = model
        self.lock = threading.Lock()
        self.plans: dict[str, Plan] = {}
        self.pickers: dict[str, Picker] = {}
        self.last_window = 0.0

    def apply(self, volcanoes: dict[str, dict[str, Any]]) -> None:
        """Take the volcanoes' settings."""
        new = plans(volcanoes)
        with self.lock:
            for vid, p in new.items():
                if self.plans.get(vid) != p:
                    self.pickers[vid] = Picker(self.model, p.min_stations)
            for vid in set(self.pickers) - set(new):
                del self.pickers[vid]
            self.plans = new

    def select(self) -> str:
        """The SeedLink selection (NET_STA:CHA,...) every volcano's picker needs, sorted; empty for none."""
        with self.lock:
            pairs = {(s.replace(".", "_"), p.channels) for p in self.plans.values() for s in p.stations}
        return ",".join(f"{s}:{c}" for s, c in sorted(pairs))

    def take_final(self) -> list[tuple[str, list[Pick]]]:
        """(volcano, picks) made final since the last call."""
        with self.lock:
            return [(vid, final) for vid, p in self.pickers.items() if (final := p.take_final())]

    def feed(self, tr: Trace, infer: bool = True) -> list[tuple[str, list[list[Pick]]]]:
        """Process one record; returns (volcano, events) for each volcano with complete events."""
        s = tr.stats
        key = f"{s.network}.{s.station}"
        out: list[tuple[str, list[list[Pick]]]] = []
        with self.lock:
            for vid, p in self.plans.items():
                if key in p.stations and fnmatch.fnmatchcase(s.channel, p.channels):
                    picker = self.pickers[vid]
                    events = picker.feed(tr, infer=infer)
                    self.last_window = max(self.last_window, picker.last_window)
                    if events:
                        out.append((vid, events))
        return out
