"""The correlation's cost on this machine: one template over one station's day of data, a network scan an hour at a
time (band-pass, correlation, stack, threshold, peaks), and event pairs."""

from __future__ import annotations

import os
import platform
import time
from typing import Any

import numpy as np

from .xcorr import bandpass, mad_threshold, many_cc, peaks, prepare, sliding_ncc, stack


def _best(fn: Any, repeat: int) -> float:  # noqa: ANN401
    out = []
    for _ in range(repeat):
        t = time.perf_counter()
        fn()
        out.append(time.perf_counter() - t)
    return min(out)


def run(hours: float, rate: float, template_s: float, stations: int, repeat: int) -> dict[str, Any]:
    """Timings in seconds (best of repeat)."""
    rng = np.random.default_rng(1)
    n = int(hours * 3600 * rate)
    m = int(template_s * rate)
    day = rng.standard_normal(n)
    tpl = bandpass(rng.standard_normal(m), rate, (2, 10))
    one = _best(lambda: sliding_ncc(tpl, day), repeat)

    chunk = int(3600 * rate)
    data = [rng.standard_normal(n + m) for _ in range(stations)]
    tpls = [bandpass(rng.standard_normal(m), rate, (2, 10)) for _ in range(stations)]

    def network() -> None:
        for c0 in range(0, n, chunk):
            c1 = min(c0 + chunk, n)
            ccs, offs = {}, {}
            for s in range(stations):
                seg = prepare(data[s][c0 : c1 + m + 200], rate, (2, 10), taper=0.002)
                ccs[str(s)] = sliding_ncc(tpls[s], seg)
                offs[str(s)] = s * 20
            st, count, lanes = stack(ccs, offs, c1 - c0)
            thr, _, _ = mad_threshold(st, 9)
            peaks(st, count, lanes, thr, 2, m)

    net = _best(network, max(1, repeat - 1))
    wins = rng.standard_normal((10_000, m))
    pairs = _best(lambda: many_cc(wins[0], wins, int(0.5 * rate)), repeat)
    return {
        "machine": f"{platform.machine()} {platform.processor() or ''}".strip(),
        "cpus": os.cpu_count(),
        "python": platform.python_version(),
        "numpy": np.__version__,
        "data": f"{hours:g} h at {rate:g} Hz ({n} samples), template {template_s:g} s ({m} samples)",
        "one_template_one_station_s": round(one, 3),
        "one_template_one_station_per_day_s": round(one * 24 / hours, 3),
        "network_scan_s": round(net, 3),
        "network_scan_per_template_per_station_per_day_s": round(net * 24 / hours / stations, 3),
        "realtime_factor_one_station": round(hours * 3600 / one),
        "event_pairs_per_s": round(10_000 / pairs),
    }
