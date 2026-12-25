"""Where samples and stills come from: the platform (FDSN dataselect and station metadata, and the data API's segment
files) as the service's own principal, or, for a deployment without infrasound sensors (the demo), a simulation of
the configured arrays: explosions and degassing from the vent and the odd coherent signal from elsewhere."""

from __future__ import annotations

import hashlib
import logging
import math
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol

import numpy as np
from kaldera import same_rate

from .array import Array, Geometry, ricker
from .dome import Frame, decode

LOG = logging.getLogger("infrasound.source")
UTC = timezone.utc
SOUND_M_S = 340.0


@dataclass
class Trace:
    """Samples in physical units (Pa, or m/s for a seismometer) from start."""

    start: datetime
    rate: float
    samples: Array


@dataclass(frozen=True)
class ArrayContext:
    """What a simulation needs to know about the array asked for."""

    geo: Geometry
    sids: tuple[str, ...]
    vent_baz_deg: float
    distance_km: float


class WaveSource(Protocol):
    """Samples and positions."""

    simulated: bool

    def fetch(  # noqa: D102
        self, sids: list[str], start: datetime, end: datetime, ctx: ArrayContext | None = None
    ) -> dict[str, Trace]: ...
    def positions(self, sids: list[str]) -> dict[str, tuple[float, float, float]]: ...  # noqa: D102


def split_sid(sid: str) -> tuple[str, str, str, str]:
    """NET.STA.LOC.CHA into its codes."""
    net, sta, loc, cha = sid.split(".")
    return net, sta, loc, cha


def on_grid(tr: Any, start: datetime, end: datetime) -> Trace | None:  # noqa: ANN401 (ObsPy Stream)
    """One channel's traces on a regular grid from start to end, gaps filled with the mean."""
    rate = float(tr[0].stats.sampling_rate)
    if rate <= 0:
        return None
    t0 = start.timestamp()
    n = round((end.timestamp() - t0) * rate)
    out = np.zeros(n)
    have = np.zeros(n, dtype=bool)
    for x in tr:
        if not same_rate(float(x.stats.sampling_rate), rate):
            continue
        first = round((x.stats.starttime.timestamp - t0) * rate)
        data = np.asarray(x.data, dtype=np.float64)
        lo, hi = max(first, 0), min(first + len(data), n)
        if hi > lo:
            out[lo:hi] = data[lo - first : hi - first]
            have[lo:hi] = True
    if have.mean() < 0.9:
        return None
    out[~have] = out[have].mean()
    return Trace(start, rate, out)


class PlatformWaves:
    """The platform's FDSN services through the SDK client; counts divided by each channel's overall sensitivity."""

    simulated = False

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client
        self._sens: dict[str, tuple[float, float]] = {}
        self._pos: dict[str, tuple[float, float, float]] = {}
        self._pos_at = 0.0
        self._lock = threading.Lock()

    def _sensitivity(self, sid: str, at: datetime) -> float:
        with self._lock:
            hit = self._sens.get(sid)
        if hit and time.monotonic() - hit[1] < 3600:
            return hit[0]
        net, sta, loc, cha = split_sid(sid)
        try:
            from obspy import UTCDateTime

            inv = self.client.get_stations(level="response", network=net, station=sta, channel=cha)
            v = float(inv.get_response(f"{net}.{sta}.{loc}.{cha}", UTCDateTime(at)).instrument_sensitivity.value)
        except Exception as e:  # without a response, counts stay counts; the detection is then uncalibrated
            LOG.warning("no sensitivity for %s: %s", sid, e)
            v = 1.0
        with self._lock:
            self._sens[sid] = (v or 1.0, time.monotonic())
        return v or 1.0

    def fetch(
        self, sids: list[str], start: datetime, end: datetime, ctx: ArrayContext | None = None
    ) -> dict[str, Trace]:
        """Each channel's calibrated samples over [start, end); a channel with under 90% of its data is left out."""
        from kaldera import NoDataError

        try:
            st = self.client.get_waveforms_bulk([(*split_sid(s), start, end) for s in sids])
        except NoDataError:
            return {}
        out = {}
        for s in sids:
            net, sta, loc, cha = split_sid(s)
            sub = st.select(network=net, station=sta, location=loc, channel=cha)
            if not len(sub):
                continue
            tr = on_grid(sub, start, end)
            if tr is not None:
                tr.samples = tr.samples / self._sensitivity(s, start)
                out[s] = tr
        return out

    def positions(self, sids: list[str]) -> dict[str, tuple[float, float, float]]:
        """Each channel's longitude, latitude and elevation from station metadata, read at most every 10 minutes."""
        with self._lock:
            fresh = self._pos and time.monotonic() - self._pos_at < 600
        if not fresh:
            try:
                inv = self.client.get_stations(level="channel")
                pos = {}
                for n in inv:
                    for s in n:
                        for c in s:
                            pos[f"{n.code}.{s.code}.{c.location_code}.{c.code}"] = (
                                float(c.longitude),
                                float(c.latitude),
                                float(c.elevation),
                            )
                with self._lock:
                    self._pos, self._pos_at = pos, time.monotonic()
            except Exception as e:  # positions configured in the document still serve
                LOG.warning("station positions not read: %s", e)
        with self._lock:
            return {s: self._pos[s] for s in sids if s in self._pos}


def _unit(*parts: object) -> float:
    """A deterministic number in [0, 1) from the parts, the same on every replica."""
    h = hashlib.sha256("|".join(map(str, parts)).encode()).digest()
    return int.from_bytes(h[:8], "big") / 2**64


@dataclass(frozen=True)
class SimEvent:
    """One simulated source: when it reaches the array's centre, from where, how long and how strong."""

    kind: str  # explosion | degassing | elsewhere
    arrival: float  # epoch seconds
    baz_deg: float
    duration_s: float
    amplitude_pa: float
    seed: int


def sim_events(array_id: str, vent_baz: float, distance_km: float, start: float, end: float) -> list[SimEvent]:
    """The simulated sources reaching the array in [start - 10 min, end)."""
    out = []
    travel = distance_km * 1000 / SOUND_M_S
    for slot in range(int((start - 600) // 900), int(end // 900) + 1):
        if _unit(array_id, "x", slot) < 0.65:
            at = slot * 900 + 30 + _unit(array_id, "xt", slot) * 800 + travel
            reduced = math.exp(math.log(2) + _unit(array_id, "xa", slot) * math.log(60))
            out.append(SimEvent("explosion", at, vent_baz, 8.0, reduced / max(distance_km, 0.1), slot))
    for slot in range(int((start - 600) // 7200), int(end // 7200) + 1):
        if _unit(array_id, "d", slot) < 0.6:
            at = slot * 7200 + _unit(array_id, "dt", slot) * 6000 + travel
            dur = 240 + _unit(array_id, "dd", slot) * 240
            out.append(SimEvent("degassing", at, vent_baz, dur, 0.04 + 0.08 * _unit(array_id, "da", slot), slot))
    for slot in range(int((start - 600) // 1800), int(end // 1800) + 1):
        if _unit(array_id, "e", slot) < 0.35:
            at = slot * 1800 + _unit(array_id, "et", slot) * 1700
            baz = (vent_baz + 60 + _unit(array_id, "eb", slot) * 240) % 360
            out.append(SimEvent("elsewhere", at, baz, 60.0, 0.05, slot))
    return [e for e in out if e.arrival + e.duration_s + 30 >= start and e.arrival - 30 < end]


def _source(e: SimEvent, rate: float) -> tuple[float, Array]:
    """The event's pressure at the array's centre on its own grid, from (arrival - 5 s)."""
    n = round((e.duration_s + 15) * rate)
    t = np.arange(n) / rate - 5.0
    if e.kind == "explosion":
        p = -ricker(t, 1.2) * e.amplitude_pa
        coda = np.where(t > 0.5, np.sin(2 * np.pi * 0.9 * t) * np.exp(-np.maximum(t - 0.5, 0.0) / 3.0), 0.0)
        return e.arrival - 5.0, np.asarray(p + 0.15 * e.amplitude_pa * coda, dtype=np.float64)
    from .array import bandpass

    rng = np.random.default_rng(e.seed + (17 if e.kind == "degassing" else 31))
    raw = bandpass(rng.normal(0, 1, n), rate, (0.8, 3.0))
    ramp = np.clip(np.minimum(t, e.duration_s - t) / 20.0, 0, 1)
    raw = raw / (np.std(raw) or 1.0)
    return e.arrival - 5.0, np.asarray(raw * ramp * e.amplitude_pa, dtype=np.float64)


class SimulatedWaves:
    """Synthetic array data for the configured arrays (flagged as simulated); seismic channels get the ground
    motion an explosion couples into the ground (a fixed acoustic-seismic ratio) over noise."""

    simulated = True
    RATE = 50.0
    COUPLING = 2.0e4  # Pa per m/s

    def fetch(
        self, sids: list[str], start: datetime, end: datetime, ctx: ArrayContext | None = None
    ) -> dict[str, Trace]:
        """Each element's pressure, or a seismic channel's velocity, over [start, end)."""
        if ctx is None:
            return {}
        t0, t1 = start.timestamp(), end.timestamp()
        n = round((t1 - t0) * self.RATE)
        t = t0 + np.arange(n) / self.RATE
        aid = ",".join(ctx.sids)
        events = sim_events(aid, ctx.vent_baz_deg, ctx.distance_km, t0, t1)
        sources = [(e, *_source(e, self.RATE)) for e in events]
        out = {}
        for s in sids:
            rng = np.random.default_rng(int(_unit(s, int(t0)) * 2**32))
            if s in ctx.sids:
                k = ctx.sids.index(s)
                x = rng.normal(0, 0.01, n)
                for e, s0, src in sources:
                    trav = math.radians((e.baz_deg + 180) % 360)
                    tau = (ctx.geo.x[k] * math.sin(trav) + ctx.geo.y[k] * math.cos(trav)) / SOUND_M_S
                    grid = s0 + np.arange(len(src)) / self.RATE
                    x += np.interp(t - tau, grid, src, left=0.0, right=0.0)
            else:
                x = rng.normal(0, 2e-7, n)
                for e, s0, src in sources:
                    if e.kind != "explosion":
                        continue
                    lead = ctx.distance_km * 1000 / SOUND_M_S - ctx.distance_km / 2.5
                    grid = s0 - lead + np.arange(len(src)) / self.RATE
                    x += np.interp(t, grid, src, left=0.0, right=0.0) / self.COUPLING
            out[s] = Trace(start, self.RATE, x)
        return out

    def positions(self, sids: list[str]) -> dict[str, tuple[float, float, float]]:
        """A simulation knows no positions; the document gives them."""
        return {}


@dataclass(frozen=True)
class Still:
    """One still file."""

    t: datetime
    sha256: str


class ImageSource(Protocol):
    """Stills of a camera."""

    def stills(self, sid: str, start: datetime, end: datetime, limit: int) -> list[Still]: ...  # noqa: D102
    def frame(self, sid: str, sha256: str, thermal: bool) -> Frame: ...  # noqa: D102


class PlatformImages:
    """Stills through the data API's segment files."""

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client

    def stills(self, sid: str, start: datetime, end: datetime, limit: int) -> list[Still]:
        """Files starting after start and before end, oldest first, at most limit."""
        out = []
        for f in self.client.segments(sid, start + timedelta(milliseconds=1), end, page_size=min(limit, 1000)):
            out.append(Still(f["start"], f["sha256"]))
            if len(out) >= limit:
                break
        return out

    def frame(self, sid: str, sha256: str, thermal: bool) -> Frame:
        """One still decoded."""
        return decode(self.client.segment_content(sid, sha256), thermal)
