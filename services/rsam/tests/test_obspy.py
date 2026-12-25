"""RSAM checked against the same minute worked out with ObsPy."""

from __future__ import annotations

import numpy as np
from obspy import Trace, UTCDateTime

import rsam


def test_minutes() -> None:
    t0 = UTCDateTime("2026-11-28T00:00:00")
    x = np.round(np.random.default_rng(3).normal(800, 250, 18000)).astype(np.int32)
    tr = Trace(x, header={"sampling_rate": 100.0, "starttime": t0})
    want = {}
    for i, win in enumerate(tr.slide(window_length=59.99, step=60)):
        want[i] = round(float(np.abs(win.copy().detrend("demean").data).mean()))
    assert rsam.minute_values([tr], t0, 3, 100.0) == want
