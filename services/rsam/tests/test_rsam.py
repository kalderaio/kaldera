"""Tests of the per-minute values: the measure, and the coverage rule."""

from __future__ import annotations

import numpy as np
from obspy import Trace, UTCDateTime

import rsam

T0 = UTCDateTime("2026-11-28T00:00:00")


def trace(x: np.ndarray, start: UTCDateTime = T0) -> Trace:
    tr = Trace(data=x.astype(np.int32))
    tr.stats.sampling_rate = 100.0
    tr.stats.starttime = start
    return tr


def test_mean_absolute_amplitude_about_the_mean() -> None:
    x = np.tile([1000, 1010, 990, 1000], 1500)  # 60 s at 100 Hz, offset 1000
    assert rsam.minute_values([trace(x)], T0, 1, 100.0) == {0: 5}


def test_a_minute_needs_95_percent_of_its_samples() -> None:
    full = np.full(6000, 7)
    full[::2] = -7
    assert rsam.minute_values([trace(full[:5700])], T0, 1, 100.0) == {0: 7}  # exactly 95 %
    assert rsam.minute_values([trace(full[:5600])], T0, 1, 100.0) == {}
    # Two pieces with a gap still count as one minute when enough samples are there.
    two = [trace(full[:3000]), trace(full[3100:], T0 + 31)]
    assert rsam.minute_values(two, T0, 1, 100.0) == {0: 7}


def test_sid() -> None:
    assert rsam.rsam_sid("XX", "ST01") == "FDSN:XX_ST01_RS_U_X_Z"
