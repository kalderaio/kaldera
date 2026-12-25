"""Site amplification factors by coda normalisation.

Late in the coda, energy is spread evenly around the source, so at a common lapse time every station would record
the same amplitude but for its site. For each chosen located event the coda window starts lapse_factor times the S
travel time to the farthest station after the origin (at least min_lapse_s) and lasts window_s; its RMS velocity in
the ASL band at each station gives log A_ij = c_j + s_i (c_j the event's coda level, s_i the site). Solved by least
squares with the stations' mean s at zero, the factors exp(s_i) have a geometric mean of 1. A station's scatter is
the standard deviation of its log10 residuals."""

from __future__ import annotations

import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

import numpy as np

from .amplitude import window_rms
from .geo import StationPos, slant, to_local
from .settings import Tuning
from .store import Store
from .waves import Source

LOG = logging.getLogger("asl.calibrate")
MIN_EVENTS = 2
MAX_EVENTS = 200


@dataclass(frozen=True)
class CodaParams:
    """Where the coda window is."""

    lapse_factor: float = 2.0
    min_lapse_s: float = 10.0
    window_s: float = 5.0

    def check(self) -> str | None:
        """A problem, or None."""
        if not (1.5 <= self.lapse_factor <= 10):
            return "lapse_factor must be 1.5 to 10"
        if not (0 <= self.min_lapse_s <= 120):
            return "min_lapse_s must be 0 to 120"
        if not (1 <= self.window_s <= 60):
            return "window_s must be 1 to 60"
        return None


def solve(
    amps: np.ndarray[Any, np.dtype[np.float64]],
) -> tuple[
    np.ndarray[Any, np.dtype[np.float64]], np.ndarray[Any, np.dtype[np.float64]], np.ndarray[Any, np.dtype[np.float64]]
]:
    """Site terms s (natural log, mean zero), event terms c, and residuals [events, stations] (NaN where missing)
    for log amplitudes [events, stations] with NaN where missing."""
    ne, ns = amps.shape
    rows, rhs = [], []
    for j in range(ne):
        for i in range(ns):
            if math.isfinite(amps[j, i]):
                r = np.zeros(ns + ne)
                r[i], r[ns + j] = 1.0, 1.0
                rows.append(r)
                rhs.append(amps[j, i])
    constraint = np.zeros(ns + ne)
    constraint[:ns] = 1.0
    rows.append(constraint * 10.0)
    rhs.append(0.0)
    x, *_ = np.linalg.lstsq(np.array(rows), np.array(rhs), rcond=None)
    s, c = x[:ns], x[ns:]
    res = amps - c[:, None] - s[None, :]
    return s, c, res


def calibrate(
    tune: Tuning, source: Source, event_ids: list[str], params: CodaParams
) -> tuple[dict[str, dict[str, float]], list[dict[str, Any]]]:
    """Per station {factor, scatter_log10, events}, and per event its time, magnitude and coda amplitudes (µm/s)."""
    assert tune.summit is not None
    metas = source.stations(list(tune.stations), tune.channel)
    stations = [StationPos(m.code, m.lat, m.lon, m.elevation_m, *to_local(m.lat, m.lon, tune.summit)) for m in metas]
    codes = [s.code for s in stations]
    vs = tune.vs_km_s * 1000.0
    table: list[list[float]] = []
    per_event: list[dict[str, Any]] = []
    for eid in event_ids:
        ev = source.event(eid)
        o = ev.get("origin") or {}
        if o.get("latitude") is None or o.get("longitude") is None:
            per_event.append({"id": eid, "used": False, "reason": "not located"})
            continue
        t0 = datetime.fromisoformat(str(o.get("time") or ev["time"]).replace("Z", "+00:00")).timestamp()
        e, n = to_local(float(o["latitude"]), float(o["longitude"]), tune.summit)
        z = -float(o.get("depth_km") or 0) * 1000.0
        ts = max(slant(e, n, z, s) for s in stations) / vs
        tc = t0 + max(params.lapse_factor * ts, params.min_lapse_s)
        motion = source.motion(codes, tune.channel, tune.band_hz, tc - 5, tc + params.window_s + 5)
        row = []
        for code in codes:
            m = motion.get(code)
            a = (
                float("nan")
                if m is None
                else float(window_rms(m.velocity, m.start, m.rate, np.array([tc]), params.window_s)[0])
            )
            row.append(math.log(a * 1e6) if math.isfinite(a) and a > 0 else float("nan"))
        got = sum(math.isfinite(x) for x in row)
        info = {
            "id": eid,
            "time": o.get("time") or ev.get("time"),
            "magnitude": ev.get("magnitude"),
            "lapse_s": round(tc - t0, 2),
            "amplitudes": {c: round(math.exp(x), 5) for c, x in zip(codes, row, strict=True) if math.isfinite(x)},
        }
        if got < 2:
            per_event.append({**info, "used": False, "reason": "coda on fewer than two stations"})
            continue
        per_event.append({**info, "used": True})
        table.append(row)
    if len(table) < MIN_EVENTS:
        raise ValueError(f"needs coda on at least {MIN_EVENTS} events; {len(table)} usable")
    amps = np.array(table)
    keep = np.isfinite(amps).any(axis=0)
    s, _, res = solve(amps[:, keep])
    out: dict[str, dict[str, float]] = {}
    for k, code in enumerate(c for c, ok in zip(codes, keep, strict=True) if ok):
        r = res[:, k][np.isfinite(res[:, k])]
        out[code] = {
            "factor": round(math.exp(float(s[k])), 4),
            "scatter_log10": round(float(np.std(r)) / math.log(10), 4) if r.size > 1 else 0.0,
            "events": int(r.size),
        }
    return out, per_event


def process_queue(store: Store, source: Source, tunings: Callable[[], dict[str, Tuning]]) -> int:
    """Run every queued calibration; returns how many finished."""
    n = 0
    while True:
        c = store.claim_calibration()
        if c is None:
            return n
        tune = tunings().get(c.volcano)
        try:
            if tune is None or tune.summit is None:
                raise ValueError("the volcano has no ASL settings or summit")
            factors, per_event = calibrate(tune, source, c.events, CodaParams(**c.params))
            c.factors, c.per_event, c.status = factors, per_event, "done"
        except Exception as e:  # any failure is the run's outcome, shown to the reviewer
            LOG.warning("calibration %s failed: %s", c.id, e)
            c.status, c.error = "failed", str(e)[:500]
        c.finished_at = datetime.now(timezone.utc)
        store.put_calibration(c)
        n += 1
