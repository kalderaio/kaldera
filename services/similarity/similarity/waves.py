"""Waveforms and station positions from the platform: FDSN dataselect and station, as the service's own principal."""

from __future__ import annotations

import logging
import math
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Protocol

import numpy as np
from kaldera import same_rate

from .xcorr import Array

LOG = logging.getLogger("similarity.waves")


@dataclass
class Segment:
    """A station's samples from start; gaps are filled with zeros and listed."""

    station: str  # NET.STA
    sid: str
    start: datetime
    rate: float
    samples: Array
    gaps: list[tuple[int, int]]


@dataclass(frozen=True)
class Request:
    """One station's channel over [start, end)."""

    station: str
    channel: str
    start: datetime
    end: datetime


class Source(Protocol):
    """Where waveforms and positions come from."""

    def fetch(self, reqs: list[Request]) -> dict[str, Segment]: ...  # noqa: D102
    def positions(self) -> dict[str, tuple[float, float, float]]: ...  # noqa: D102


def sid_of(net: str, sta: str, loc: str, cha: str) -> str:
    """The FDSN source identifier of a channel."""
    return f"FDSN:{net}_{sta}_{loc}_{cha[0]}_{cha[1]}_{cha[2]}"


class PlatformSource:
    """The platform's FDSN services through the SDK client (ObsPy reads the miniSEED)."""

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client
        self._pos: dict[str, tuple[float, float, float]] = {}
        self._pos_at = 0.0
        self._lock = threading.Lock()

    def fetch(self, reqs: list[Request]) -> dict[str, Segment]:
        """Each request's samples, merged and gap-filled; a station without data is left out."""
        from kaldera import NoDataError

        if not reqs:
            return {}
        sel = []
        for r in reqs:
            net, sta = r.station.split(".", 1)
            sel.append((net, sta, "*", r.channel, r.start, r.end))
        try:
            st = self.client.get_waveforms_bulk(sel)
        except NoDataError:
            return {}
        out: dict[str, Segment] = {}
        for r in reqs:
            net, sta = r.station.split(".", 1)
            sub = st.select(network=net, station=sta, channel=r.channel)
            if not len(sub):
                continue
            loc = sorted({tr.stats.location for tr in sub})[0]
            sub = sub.select(location=loc)
            seg = to_segment(r, sub)
            if seg is not None:
                out[r.station] = seg
        return out

    def positions(self) -> dict[str, tuple[float, float, float]]:
        """Every station's latitude, longitude and elevation (m), read at most every 10 minutes."""
        import time

        with self._lock:
            if self._pos and time.monotonic() - self._pos_at < 600:
                return dict(self._pos)
        try:
            inv = self.client.get_stations(level="station")
            pos = {f"{n.code}.{s.code}": (s.latitude, s.longitude, s.elevation) for n in inv for s in n}
        except Exception as e:  # positions are a refinement; without them only picked stations are used
            LOG.warning("station positions not read: %s", e)
            return dict(self._pos)
        with self._lock:
            self._pos, self._pos_at = pos, time.monotonic()
        return dict(pos)


def to_segment(r: Request, traces: Any) -> Segment | None:  # noqa: ANN401 (an ObsPy Stream)
    """One station's traces on one axis from r.start to r.end at their rate, with gaps zero-filled."""
    rate = float(traces[0].stats.sampling_rate)
    if rate <= 0:
        return None
    t0 = r.start.timestamp()
    n = round((r.end.timestamp() - t0) * rate)
    out = np.zeros(n)
    have = np.zeros(n, dtype=bool)
    sid = ""
    for tr in traces:
        if not same_rate(float(tr.stats.sampling_rate), rate):
            continue
        s = tr.stats
        sid = sid or sid_of(s.network, s.station, s.location, s.channel)
        first = round((s.starttime.timestamp - t0) * rate)
        data = np.asarray(tr.data, dtype=np.float64)
        lo, hi = max(first, 0), min(first + len(data), n)
        if hi > lo:
            seg = data[lo - first : hi - first]
            out[lo:hi] = seg
            have[lo:hi] = True
    if not have.any():
        return None
    # The offset is removed over what is present, so filled gaps sit at zero.
    out[have] -= out[have].mean()
    gaps = _runs(~have)
    return Segment(r.station, sid, datetime.fromtimestamp(t0, timezone.utc), rate, out, gaps)


def _runs(mask: np.ndarray[Any, np.dtype[np.bool_]]) -> list[tuple[int, int]]:
    if not mask.any():
        return []
    d = np.diff(np.r_[0, mask.astype(np.int8), 0])
    starts, ends = np.flatnonzero(d == 1), np.flatnonzero(d == -1)
    return [(int(a), int(b)) for a, b in zip(starts, ends, strict=True)]


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(min(1.0, a)))
