"""The band amplitudes checked against ObsPy's Butterworth filters on broadband noise."""

from __future__ import annotations

import numpy as np
import pytest
from obspy import Trace

import spectral
from spectral.measures import measure

RATE = 100.0


def band(x: np.ndarray, lo: float, hi: float, displacement: bool = False) -> np.ndarray:
    tr = Trace(x - x.mean(), header={"sampling_rate": RATE})
    tr.taper(None, max_length=5)
    if displacement:
        tr.filter("highpass", freq=0.5, corners=4, zerophase=True).integrate()
    tr.filter("bandpass", freqmin=lo, freqmax=hi, corners=8, zerophase=True)
    out: np.ndarray = np.abs(tr.data[1000:-1000])
    return out


def test_against_steep_filters() -> None:
    rng = np.random.default_rng(4)
    x = 5000 + np.cumsum(rng.normal(0, 100, 80000)) * 0.02 + rng.normal(0, 100, 80000)
    cfg = spectral.config_from_settings({})
    got = measure(x, np.ones(len(x), bool), slice(1000, len(x) - 1000), RATE, cfg)
    for b, v in zip(cfg.ssam, got.ssam, strict=True):
        if b[0] >= 1:
            assert v == pytest.approx(float(band(x, *b).mean()), rel=0.05), b
    fi = np.log10(band(x, *cfg.fi_upper).mean() / band(x, *cfg.fi_lower).mean())
    assert got.fi == pytest.approx(float(fi), abs=0.03)
    dsar = np.median(band(x, *cfg.dsar_num, True)) / np.median(band(x, *cfg.dsar_den, True))
    assert got.dsar == pytest.approx(float(dsar), rel=0.05)
