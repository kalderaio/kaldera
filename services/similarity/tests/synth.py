"""Synthetic repeating sources: continuous 100 Hz records at a few stations with families of identical waveforms
(scaled), unique events and noise, and the catalogue events a detector would have posted for them."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import numpy as np
from scipy import signal

from similarity.waves import Request, Segment

RATE = 100.0
T0 = datetime(2026, 11, 1, tzinfo=timezone.utc)
STATIONS = ("XX.ST01", "XX.ST02", "XX.ST03", "XX.ST04")


def wavelet(rng: np.random.Generator, seconds: float = 6.0, band: tuple[float, float] = (2, 12)) -> np.ndarray:
    """A band-limited burst with a sharp onset and an exponential coda."""
    n = int(seconds * RATE)
    x = rng.standard_normal(n)
    sos = signal.butter(4, band, btype="bandpass", fs=RATE, output="sos")
    x = signal.sosfilt(sos, x)
    t = np.arange(n) / RATE
    env = (1 - np.exp(-t / 0.05)) * np.exp(-t / 1.5)
    y: np.ndarray = x * env
    y /= float(np.max(np.abs(y)))
    return y


@dataclass
class Truth:
    """One synthetic event."""

    id: str
    family: str | None  # None for a unique event
    time: datetime  # origin
    amplitude: float
    in_catalogue: bool = True
    picks: dict[str, datetime] = field(default_factory=dict)


@dataclass
class World:
    """Records, the events in them, and their catalogue entries."""

    start: datetime
    data: dict[str, np.ndarray]
    events: list[Truth]
    noise: float

    def catalogue(self) -> list[dict[str, object]]:
        """The catalogue events (with P picks and an origin), as the events service returns them."""
        out: list[dict[str, object]] = []
        for e in self.events:
            if not e.in_catalogue:
                continue
            out.append(
                {
                    "id": e.id,
                    "catalogue": "main",
                    "volcano": "testvolcano",
                    "time": e.time.isoformat().replace("+00:00", "Z"),
                    "duration_s": 15.0,
                    "type": "VTB" if e.family else "LF",
                    "version": 3,
                    "magnitude": round(float(np.log10(e.amplitude)) + 1.0, 2),
                    "origin": {"time": e.time.isoformat(), "latitude": -7.54, "longitude": 100.44, "depth_km": 2.0},
                    "picks": [
                        {"sid": f"FDSN:{s.replace('.', '_')}_00_H_H_Z", "phase": "P", "time": t.isoformat()}
                        for s, t in e.picks.items()
                    ],
                }
            )
        return out


def build(
    hours: float = 6.0,
    families: int = 3,
    per_family: int = 8,
    hidden_per_family: int = 4,
    unique: int = 12,
    noise: float = 0.04,
    seed: int = 7,
) -> World:
    """A record with families of repeats (some left out of the catalogue, for template matching to find), unique
    events and noise. Moveouts per family differ across stations, as sources in different places do."""
    rng = np.random.default_rng(seed)
    n = int(hours * 3600 * RATE)
    data = {s: noise * rng.standard_normal(n) for s in STATIONS}
    shapes = {f"F{k}": {s: wavelet(rng) for s in STATIONS} for k in range(families)}
    moveout = {f: {s: float(rng.uniform(0.5, 3.0)) for s in STATIONS} for f in shapes}
    slots = rng.permutation(int(hours * 3600 / 60) - 2)[: families * (per_family + hidden_per_family) + unique]
    events: list[Truth] = []
    k = 0
    for f in shapes:
        for j in range(per_family + hidden_per_family):
            t = T0 + timedelta(seconds=float(slots[k] * 60 + 30 + rng.uniform(0, 10)))
            k += 1
            amp = float(10 ** rng.uniform(-0.3, 0.5))
            events.append(Truth(f"{f}-{j:02d}", f, t, amp, in_catalogue=j < per_family))
    for j in range(unique):
        t = T0 + timedelta(seconds=float(slots[k] * 60 + 30 + rng.uniform(0, 10)))
        k += 1
        events.append(Truth(f"U-{j:02d}", None, t, float(10 ** rng.uniform(-0.3, 0.5))))
    for e in events:
        mv = moveout[e.family] if e.family else {s: float(rng.uniform(0.5, 3.0)) for s in STATIONS}
        for s in STATIONS:
            w = shapes[e.family][s] if e.family else wavelet(rng)
            at = e.time + timedelta(seconds=mv[s])
            # Picks carry the jitter a picker's do.
            e.picks[s] = at + timedelta(seconds=float(rng.normal(0, 0.03)))
            i = round((at - T0).total_seconds() * RATE)
            data[s][i : i + len(w)] += e.amplitude * w[: max(0, min(len(w), n - i))]
    events.sort(key=lambda e: e.time)
    return World(T0, data, events, noise)


class FakeSource:
    """Serves the world's records as FDSN dataselect would."""

    def __init__(self, world: World, missing: frozenset[str] = frozenset()) -> None:
        self.world = world
        self.missing = missing
        self.requests = 0

    def fetch(self, reqs: list[Request]) -> dict[str, Segment]:
        """Each station's slice (zero outside the record, listed as a gap)."""
        self.requests += 1
        out = {}
        for r in reqs:
            if r.station in self.missing or r.station not in self.world.data:
                continue
            x = self.world.data[r.station]
            i0 = round((r.start - self.world.start).total_seconds() * RATE)
            i1 = round((r.end - self.world.start).total_seconds() * RATE)
            seg = np.zeros(i1 - i0)
            lo, hi = max(i0, 0), min(i1, len(x))
            if hi > lo:
                seg[lo - i0 : hi - i0] = x[lo:hi]
            gaps = []
            if i0 < 0:
                gaps.append((0, min(-i0, i1 - i0)))
            if i1 > len(x):
                gaps.append((max(0, len(x) - i0), i1 - i0))
            sid = f"FDSN:{r.station.replace('.', '_')}_00_H_H_Z"
            out[r.station] = Segment(r.station, sid, r.start, RATE, seg, gaps)
        return out

    def positions(self) -> dict[str, tuple[float, float, float]]:
        """No positions: windows come from picks."""
        return {}
