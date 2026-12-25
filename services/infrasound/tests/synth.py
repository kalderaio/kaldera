"""Synthetic arrays, arrivals and camera frames for the tests."""

from __future__ import annotations

import math
import zlib
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from infrasound.array import Array, Geometry, ricker
from infrasound.dome import Frame, frame_of
from infrasound.source import ArrayContext, Still, Trace

T0 = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)
VENT = (100.446, -7.541)
SID_V = "FDSN:XX_ST01_CM_Y_I_V"
SID_T = "FDSN:XX_ST01_CM_Y_I_T"
# A five-element array about 4.5 km south-west of the vent, aperture about 250 m.
ELEMENTS: list[dict[str, Any]] = [
    {"station": "XX.IS01", "lon": 100.4150, "lat": -7.5700},
    {"station": "XX.IS02", "lon": 100.4170, "lat": -7.5703},
    {"station": "XX.IS03", "lon": 100.4158, "lat": -7.5683},
    {"station": "XX.IS04", "lon": 100.4142, "lat": -7.5712},
    {"station": "XX.IS05", "lon": 100.4160, "lat": -7.5698},
]


def doc(**over: Any) -> dict[str, Any]:
    """A valid arrays document."""
    d: dict[str, Any] = {
        "vent": {"lon": VENT[0], "lat": VENT[1]},
        "arrays": [
            {
                "id": "IS-A",
                "name": "South-west array",
                "channel": "BDF",
                "elements": ELEMENTS,
                "seismic": "XX.ST01..HHZ",
            }
        ],
        "processing": {"band_hz": [0.5, 5], "window_s": 20, "step_s": 5, "lag_s": 60},
        "detection": {"explosion_min_reduced_pa": 1.0},
        "alarm": {"window_min": 30, "watch_reduced_pa": 5, "warning_reduced_pa": 50},
    }
    d.update(over)
    return d


def wave_at(geo: Geometry, rate: float, n: int, baz: float, vel: float, at_s: float, src: Any) -> Array:
    """Every element's trace of one plane-wave source function src(t) arriving at the centre at at_s."""
    t = np.arange(n) / rate
    trav = math.radians((baz + 180) % 360)
    out = np.zeros((len(geo.x), n))
    for k in range(len(geo.x)):
        tau = (geo.x[k] * math.sin(trav) + geo.y[k] * math.cos(trav)) / vel
        out[k] = src(t - at_s - tau)
    return out


def explosion(amp: float) -> Any:
    """An N-wave-like pulse with a short coda."""

    def f(t: Array) -> Array:
        coda = np.where(t > 0.5, np.sin(2 * np.pi * 0.9 * t) * np.exp(-np.maximum(t - 0.5, 0.0) / 3.0), 0.0)
        return np.asarray(-amp * ricker(t, 1.2) + 0.15 * amp * coda, dtype=np.float64)

    return f


def tremor(amp: float, dur: float, seed: int = 3) -> Any:
    """A sustained band-limited signal of dur seconds."""
    from infrasound.array import bandpass

    rate = 50.0
    rng = np.random.default_rng(seed)
    grid = np.arange(round((dur + 20) * rate)) / rate - 10
    raw = bandpass(rng.normal(0, 1, len(grid)), rate, (0.8, 3.0))
    raw = raw / raw.std() * amp * np.clip(np.minimum(grid, dur - grid) / 10, 0, 1)

    def f(t: Array) -> Array:
        return np.interp(t, grid, raw, left=0.0, right=0.0)

    return f


class ScriptedWaves:
    """A source playing scripted plane waves over noise for the context's array, and a coupled seismic channel."""

    simulated = False

    def __init__(
        self, arrivals: list[tuple[datetime, float, float, Any]], rate: float = 50.0, noise: float = 0.01
    ) -> None:
        self.arrivals, self.rate, self.noise = arrivals, rate, noise
        self.calls = 0

    def fetch(
        self, sids: list[str], start: datetime, end: datetime, ctx: ArrayContext | None = None
    ) -> dict[str, Trace]:
        self.calls += 1
        assert ctx is not None
        n = round((end - start).total_seconds() * self.rate)
        out = {}
        for s in sids:
            rng = np.random.default_rng(zlib.crc32(f"{s}|{start.timestamp()}".encode()))
            if s in ctx.sids:
                x = rng.normal(0, self.noise, n)
                k = ctx.sids.index(s)
                for at, baz, vel, src in self.arrivals:
                    g = Geometry(ctx.geo.lon, ctx.geo.lat, ctx.geo.x[k : k + 1], ctx.geo.y[k : k + 1])
                    x += wave_at(g, self.rate, n, baz, vel, (at - start).total_seconds(), src)[0]
            else:
                x = rng.normal(0, 1e-8, n)
                for at, _b, _v, src in self.arrivals:
                    t = np.arange(n) / self.rate - (at - start).total_seconds() + 12
                    x += src(t) / 1e4
            out[s] = Trace(start, self.rate, x)
        return out

    def positions(self, sids: list[str]) -> dict[str, tuple[float, float, float]]:
        return {}


def scene(
    w: int, h: int, dome_h: float, dome_w: float, base_y: float, sky: float = 200.0, rock: float = 60.0
) -> np.ndarray[Any, Any]:
    """A grey image: sky above a half-ellipse dome standing on a flat foot at base_y (fractions)."""
    img = np.full((h, w), sky)
    yy, xx = np.mgrid[0:h, 0:w]
    by = base_y * h
    cx = w / 2
    a, b = dome_w * w / 2, dome_h * h
    inside = ((xx - cx) / a) ** 2 + ((yy - by) / b) ** 2 <= 1
    img[inside & (yy <= by)] = rock
    img[yy > by] = rock
    rng = np.random.default_rng(1)
    img = img + rng.normal(0, 3, img.shape)
    return np.repeat(np.clip(img, 0, 255)[:, :, None], 3, axis=2).astype(np.uint8)


def frame(img: np.ndarray[Any, Any], thermal: bool = False) -> Frame:
    """A frame from an RGB array."""
    return frame_of(img, thermal)


class FakeImages:
    """Stills served from memory."""

    def __init__(self) -> None:
        self.files: dict[str, list[tuple[Still, Frame]]] = {}

    def add(self, sid: str, t: datetime, f: Frame) -> None:
        self.files.setdefault(sid, []).append((Still(t, f"{int(t.timestamp()):064x}"), f))

    def stills(self, sid: str, start: datetime, end: datetime, limit: int) -> list[Still]:
        return [s for s, _ in self.files.get(sid, []) if start < s.t < end][:limit]

    def frame(self, sid: str, sha256: str, thermal: bool) -> Frame:
        return next(f for s, f in self.files[sid] if s.sha256 == sha256)


def minutes(n: float) -> timedelta:
    """n minutes."""
    return timedelta(minutes=n)
