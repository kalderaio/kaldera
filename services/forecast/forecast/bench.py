"""Benchmark one station-pair-day on this machine: two stations' 24 h of 100 Hz noise prepared, cross-correlated in
30-minute windows and stacked, then stored compactly; and a year of dv/v measured by stretching."""

from __future__ import annotations

import time
from typing import Any

import numpy as np

from .dvv import Params, correlate_day, encode, moving_stack, preprocess, stretch_many


def run(
    rate: float = 100.0, hours: float = 24.0, band: tuple[float, float] = (0.5, 2.0), repeat: int = 3
) -> dict[str, Any]:
    """Timings in seconds (best of repeat) and the stored size."""
    p = Params(band_hz=band, fs=float(max(10, int(np.ceil(5 * band[1])))))
    rng = np.random.default_rng(0)
    n = int(hours * 3600 * rate)
    src = rng.normal(size=n + 500)
    a = (src[500:] + 0.5 * rng.normal(size=n)) * 1e3
    b = (src[300 : 300 + n] + 0.5 * rng.normal(size=n)) * 1e3
    best: dict[str, float] = {}
    cc = np.zeros(0)
    for _ in range(repeat):
        t0 = time.perf_counter()
        pa, pb = preprocess(a, rate, p), preprocess(b, rate, p)
        t1 = time.perf_counter()
        cc, used = correlate_day(pa, pb, p)
        t2 = time.perf_counter()
        blob = encode(cc)
        t3 = time.perf_counter()
        for k, v in (
            ("prepare_two_stations", t1 - t0),
            ("correlate", t2 - t1),
            ("encode", t3 - t2),
            ("total", t3 - t0),
        ):
            best[k] = min(best.get(k, 1e9), v)
    days = np.stack([cc + 0.05 * rng.normal(size=len(cc)) for _ in range(365)])
    t4 = time.perf_counter()
    stretch_many(days.mean(axis=0), moving_stack(days, 5), p)
    t5 = time.perf_counter()
    return {
        "samples_per_station": n,
        "rate_hz": rate,
        "working_rate_hz": p.fs,
        "windows": used,
        "seconds": {k: round(v, 3) for k, v in best.items()},
        "stored_bytes": len(blob),
        "dvv_year_seconds": round(t5 - t4, 3),
    }
