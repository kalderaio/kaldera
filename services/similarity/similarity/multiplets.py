"""Multiplets: each located event's windows on the reference stations, correlated with the volcano's events within
lookback_days either side, the pairs kept, and the families rebuilt (cluster.py has the linkage rule).

A window is anchored on the station's pick of the volcano's phase (P or S). A reference station without that pick
is anchored on the arrival predicted from the origin (homogeneous velocity from the volcano's location settings;
an S from a P pick by Vp/Vs), and flagged as predicted. Each window is cut from a longer stretch that is
detrended, tapered and band-passed first, so the filter's edges fall outside it.
"""

from __future__ import annotations

import logging
import math
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from . import cluster
from .settings import Tuning
from .store import FLOOR, EventRow, Pair, Store, Window, new_id
from .waves import Request, Source, distance_km
from .xcorr import many_cc, prepare

LOG = logging.getLogger("similarity.multiplets")
PAD_S = 3.0


def ts(s: str) -> datetime:
    """An RFC 3339 time."""
    t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def station_of(sid: str) -> str:
    """NET.STA of an FDSN source identifier."""
    parts = sid.removeprefix("FDSN:").split("_")
    return f"{parts[0]}.{parts[1]}" if len(parts) >= 2 else sid


def anchors(
    ev: dict[str, Any], tune: Tuning, positions: dict[str, tuple[float, float, float]]
) -> dict[str, tuple[datetime, bool]]:
    """Each reference station's anchor time, and whether it is predicted rather than picked."""
    picks: dict[tuple[str, str], datetime] = {}
    for p in ev.get("picks") or []:
        key = (station_of(p["sid"]), p["phase"])
        t = ts(p["time"])
        if key not in picks or t < picks[key]:
            picks[key] = t
    origin = ev.get("origin") or None
    ot = ts(origin["time"]) if origin and origin.get("time") else None
    out: dict[str, tuple[datetime, bool]] = {}
    for st in tune.stations:
        if (st, tune.phase) in picks:
            out[st] = (picks[(st, tune.phase)], False)
            continue
        if ot is None:
            continue
        if tune.phase == "S" and (st, "P") in picks:
            out[st] = (ot + (picks[(st, "P")] - ot) * tune.vp_vs, True)
            continue
        if st not in positions or origin is None or origin.get("latitude") is None:
            continue
        lat, lon, elev = positions[st]
        h = distance_km(origin["latitude"], origin["longitude"], lat, lon)
        z = float(origin.get("depth_km") or 0.0) + elev / 1000.0
        d = math.hypot(h, z)
        v = tune.vp_km_s if tune.phase == "P" else tune.vp_km_s / tune.vp_vs
        out[st] = (ot + timedelta(seconds=d / v), True)
    return out


@dataclass
class Outcome:
    """What processing one event did."""

    event: str
    windows: int
    pairs: int
    family: str | None
    skipped: str = ""


class Multiplets:
    """Processes events into windows, pairs and families."""

    def __init__(self, store: Store, source: Source) -> None:
        self.store = store
        self.source = source
        self._locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()

    def lock(self, volcano: str) -> threading.Lock:
        """One volcano's processing lock (families are rebuilt one at a time)."""
        with self._guard:
            return self._locks.setdefault(volcano, threading.Lock())

    def windows(self, ev: dict[str, Any], tune: Tuning) -> tuple[list[Window], float | None]:
        """The event's windows on the reference stations, and its amplitude (median peak of the windows, counts)."""
        anc = anchors(ev, tune, self.source.positions())
        if not anc:
            return [], None
        reqs = [
            Request(
                st,
                tune.channel,
                t - timedelta(seconds=tune.pre_s + PAD_S),
                t + timedelta(seconds=tune.post_s + PAD_S),
            )
            for st, (t, _) in sorted(anc.items())
        ]
        segs = self.source.fetch(reqs)
        out = []
        for st, (t, predicted) in sorted(anc.items()):
            seg = segs.get(st)
            if seg is None:
                continue
            n = round((tune.pre_s + tune.post_s) * seg.rate)
            i0 = round((t.timestamp() - tune.pre_s - seg.start.timestamp()) * seg.rate)
            if i0 < 0 or i0 + n > len(seg.samples) or any(a < i0 + n and b > i0 for a, b in seg.gaps):
                continue
            y = prepare(seg.samples, seg.rate, tune.band_hz)[i0 : i0 + n]
            if not np.any(y):
                continue
            start = seg.start + timedelta(seconds=i0 / seg.rate)
            out.append(Window(st, seg.sid, start, t, seg.rate, predicted, y))
        amps = [float(np.max(np.abs(w.samples))) for w in out]
        return out, (float(np.median(amps)) if amps else None)

    def process(self, ev: dict[str, Any], tune: Tuning) -> Outcome:
        """Window, correlate and cluster one catalogue event."""
        with self.lock(tune.volcano):
            wins, amp = self.windows(ev, tune)
            origin = ev.get("origin") or {}
            row = EventRow(
                ev["id"],
                tune.volcano,
                ts(ev["time"]),
                float(ev.get("duration_s") or 0.0),
                str(ev.get("type") or ""),
                ev.get("magnitude"),
                amp,
                origin.get("latitude"),
                origin.get("longitude"),
                origin.get("depth_km"),
                int(ev.get("version") or 0),
                tune.signature,
            )
            self.store.put_event(row, wins)
            if len(wins) < tune.min_stations:
                self.recluster(tune)
                return Outcome(row.id, len(wins), 0, None, "too few reference stations with data")
            pairs = self.correlate(row, {w.station: w for w in wins}, tune)
            self.store.put_pairs(pairs)
            self.recluster(tune)
            fam = self.store.memberships(tune.volcano).get(row.id)
            return Outcome(row.id, len(wins), len(pairs), fam)

    def correlate(self, row: EventRow, mine: dict[str, Window], tune: Tuning) -> list[Pair]:
        """The new event against its neighbours in time: the pairs at or above the storage floor."""
        span = timedelta(days=tune.lookback_days)
        others = [
            e
            for e in self.store.events(tune.volcano, row.time - span, row.time + span)
            if e.id != row.id and e.signature == tune.signature
        ]
        if not others:
            return []
        wins = self.store.windows([e.id for e in others])
        total: dict[str, float] = {}
        count: dict[str, int] = {}
        per: dict[str, dict[str, float]] = {}
        lags: dict[str, dict[str, float]] = {}
        for st, w in mine.items():
            ids = [e.id for e in others if st in wins.get(e.id, {}) and len(wins[e.id][st].samples) == len(w.samples)]
            if not ids:
                continue
            rows = np.stack([wins[i][st].samples for i in ids])
            cc, lag = many_cc(w.samples, rows, round(tune.max_lag_s * w.rate))
            for i, c, lg in zip(ids, cc, lag, strict=True):
                total[i] = total.get(i, 0.0) + float(c)
                count[i] = count.get(i, 0) + 1
                per.setdefault(i, {})[st] = round(float(c), 4)
                lags.setdefault(i, {})[st] = round(float(lg) / w.rate, 4)
        out = []
        for i, n in count.items():
            if n < tune.min_stations:
                continue
            net = total[i] / n
            if net < FLOOR:
                continue
            # Lags are stored as b relative to a.
            a, b, sign = (row.id, i, 1.0) if row.id < i else (i, row.id, -1.0)
            out.append(Pair(tune.volcano, a, b, round(net, 4), n, per[i], {k: sign * v for k, v in lags[i].items()}))
        return out

    def recluster(self, tune: Tuning) -> dict[str, set[str]]:
        """Rebuild the volcano's families from its pairs at the current threshold."""
        pairs = self.store.pairs(tune.volcano, tune.cc_threshold)
        comps = cluster.components((p.a, p.b) for p in pairs)
        fams = self.store.families(tune.volcano)
        old = {f.id: set(self.store.members(f.id)) for f in fams}
        age = {f.id: f.seq for f in fams}
        out, gone = cluster.reconcile(old, age, comps, lambda: new_id("fam"))
        ccs = {(p.a, p.b): p.cc for p in pairs}
        masters = {fid: cluster.master(sorted(m), ccs) for fid, m in out.items()}
        self.store.save_families(tune.volcano, out, gone, masters)
        return out
