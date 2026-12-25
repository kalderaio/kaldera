"""Station triggers combined into network events: coincidence, the end of an event, and merging re-triggers."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

import numpy as np
from kaldera import same_rate
from obspy import Trace

from .onset import refine
from .stalta import Channel, Tuning

COINCIDENCE_S = 10.0
MAX_EVENT_S = 300.0


@dataclass
class Trigger:
    """One channel's trigger."""

    sid: str
    on: float
    off: float | None = None
    peak: float = 0.0

    @property
    def station(self) -> str:
        """The station (FDSN:NET_STA): its channels count once."""
        return "_".join(self.sid.split("_")[:2])


@dataclass
class Network:
    """Station triggers combined into network events."""

    min_stations: int
    tuning: Tuning = field(default_factory=Tuning)
    open: dict[str, Trigger] = field(default_factory=dict)  # by sid, still on
    recent: list[Trigger] = field(default_factory=list)  # ended, or on, within the coincidence window of a group
    held: dict[str, Any] | None = None  # the last event, kept merge_s after its end in case it continues
    lone: list[Trigger] = field(default_factory=list)  # triggers no network event took, still written as picks

    def channel(self, sid: str, start: float, rate: float, ratio: np.ndarray) -> None:
        """Advance one channel's trigger state over its ratios."""
        t = self.open.get(sid)
        for i, r in enumerate(ratio):
            now = start + i / rate
            if t is None and r > self.tuning.trigger_on:
                t = Trigger(sid, now)
                self.open[sid] = t
                self.recent.append(t)
            elif t is not None:
                t.peak = max(t.peak, float(r))
                if r < self.tuning.trigger_off or now - t.on > MAX_EVENT_S:
                    t.off = now
                    del self.open[sid]
                    t = None

    def collect(self, now: float) -> list[dict[str, Any]]:
        """Network events that have ended by now: groups of at least min_stations triggers within the window."""
        self.recent.sort(key=lambda t: t.on)
        out: list[dict[str, Any]] = []
        while self.recent:
            first = self.recent[0]
            group: list[Trigger] = []
            seen: set[str] = set()
            for t in self.recent:
                if t.on - first.on <= COINCIDENCE_S and t.station not in seen:
                    group.append(t)
                    seen.add(t.station)
            if now - first.on < COINCIDENCE_S:
                break  # more stations may still trigger
            if len(group) < self.min_stations:
                self.recent.remove(first)  # a lone trigger: noise, or a station-local event
                self.lone.append(first)
                continue
            if any(t.off is None for t in group) and now - first.on < MAX_EVENT_S:
                break  # still going
            end = max((t.off if t.off is not None else first.on + MAX_EVENT_S) for t in group)
            out.append({"time": first.on, "duration": end - first.on, "triggers": group})
            for t in group:
                self.recent.remove(t)
        return self._merge(out, now)

    def _merge(self, evs: list[dict[str, Any]], now: float) -> list[dict[str, Any]]:
        """Join events separated by less than merge_s; release an event once nothing joined it for merge_s."""
        ready: list[dict[str, Any]] = []
        for ev in evs:
            h = self.held
            if h is not None:
                h_end = h["time"] + h["duration"]
                end = max(h_end, ev["time"] + ev["duration"])
                if ev["time"] - h_end <= self.tuning.merge_s and end - h["time"] <= MAX_EVENT_S:
                    h["duration"] = end - h["time"]
                    have = {t.station for t in h["triggers"]}
                    h["triggers"] += [t for t in ev["triggers"] if t.station not in have]  # keep each station's first
                    continue
                ready.append(h)
            self.held = ev
        h = self.held
        if h is not None and now - (h["time"] + h["duration"]) > self.tuning.merge_s and not self._continuing(h):
            ready.append(h)
            self.held = None
        return ready

    def _continuing(self, h: dict[str, Any]) -> bool:
        """Whether a trigger that could join the held event is still forming."""
        h_end = h["time"] + h["duration"]
        return any(t.on - h_end <= self.tuning.merge_s for t in self.recent)


class Detector:
    """Channels and the network logic; feed() takes ObsPy traces as they arrive."""

    def __init__(self, min_stations: int, tuning: Tuning | None = None) -> None:
        self.tuning = tuning or Tuning()
        self.channels: dict[str, Channel] = {}
        self.net = Network(min_stations, self.tuning)
        self.last_data = 0.0

    def take_lone(self) -> list[Trigger]:
        """The triggers that made no network event since the last call, their onsets refined: picks no event uses,
        kept for the associator."""
        out, self.net.lone = self.net.lone, []
        for t in out:
            if t.sid in self.channels:
                t.on = refine(self.channels[t.sid].history, t.on)
        return out

    def feed(self, tr: Trace) -> list[dict[str, Any]]:
        """Process one record; returns the network events that ended."""
        s = tr.stats
        sid = f"FDSN:{s.network}_{s.station}_{s.location}_{'_'.join(s.channel)}"
        ch = self.channels.get(sid)
        if ch is None or not same_rate(ch.rate, s.sampling_rate):  # a drifting clock is not a new channel
            ch = self.channels[sid] = Channel(s.sampling_rate, self.tuning)
        start = float(s.starttime.timestamp)
        ratio = ch.feed(start, np.asarray(tr.data))
        self.net.channel(sid, start, s.sampling_rate, ratio)
        self.last_data = time.time()
        events = self.net.collect(start + len(ratio) / s.sampling_rate)
        for ev in events:  # the trigger is late on an emergent arrival: refine each onset (AIC), then the event time
            end = ev["time"] + ev["duration"]
            for t in ev["triggers"]:
                if t.sid in self.channels:
                    t.on = refine(self.channels[t.sid].history, t.on)
            ev["time"] = min(t.on for t in ev["triggers"])
            ev["duration"] = end - ev["time"]
        return events
