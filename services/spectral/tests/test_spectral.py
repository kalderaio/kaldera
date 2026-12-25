"""Tests of the per-minute values on synthetic signals: the measures, the coverage rule, purity and configuration."""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest
from obspy import Trace, UTCDateTime

import spectral

T0 = UTCDateTime("2026-11-28T00:00:00")
RATE = 100.0
CFG = spectral.config_from_settings({})


def trace(x: np.ndarray, start: UTCDateTime = T0 - 10, rate: float = RATE) -> Trace:
    tr = Trace(data=np.round(x).astype(np.int32))
    tr.stats.sampling_rate = rate
    tr.stats.starttime = start
    return tr


def signal(minutes: int, *parts: tuple[float, float], noise: float = 0.0, rate: float = RATE) -> np.ndarray:
    """Velocity in counts: sines of (frequency Hz, amplitude) over the minutes plus 10 s on each side."""
    t = np.arange(round((minutes * 60 + 20) * rate)) / rate
    x = 5000 + sum(a * np.sin(2 * np.pi * f * t + 0.3) for f, a in parts)
    return np.asarray(x + noise * np.random.default_rng(1).standard_normal(len(t)))


def one(values: dict[tuple[str, str], dict[int, int]], loc: str, cha: str) -> int | None:
    return values[(loc, cha)].get(0)


def test_a_sine_lands_in_its_ssam_band() -> None:
    v = spectral.minute_values([trace(signal(1, (2.0, 1000.0)))], T0, 1, RATE, CFG)
    ssam = [one(v, "SS", spectral.ssam_channel(k)) or 0 for k in range(16)]
    lo, hi = CFG.ssam[int(np.argmax(ssam))]
    assert lo <= 2.0 < hi
    assert ssam[int(np.argmax(ssam))] == pytest.approx(2 / np.pi * 1000, rel=0.03)
    assert sorted(ssam)[-2] < 0.1 * max(ssam)


def test_frequency_index_sign() -> None:
    high = spectral.minute_values([trace(signal(1, (15.0, 1000.0), noise=20))], T0, 1, RATE, CFG)
    low = spectral.minute_values([trace(signal(1, (1.5, 1000.0), noise=20))], T0, 1, RATE, CFG)
    assert (one(high, "FI", "UXZ") or 0) > 0
    assert (one(low, "FI", "UXZ") or 0) < 0


@pytest.mark.parametrize("ratio", [0.5, 1.0, 3.0])
def test_dsar_of_known_displacement(ratio: float) -> None:
    # Displacement ratio a6 / a12 between a 6 Hz and a 12 Hz component; velocity amplitude is 2*pi*f times that.
    a12 = 10.0
    x = signal(1, (6.0, 2 * np.pi * 6 * ratio * a12), (12.0, 2 * np.pi * 12 * a12))
    v = spectral.minute_values([trace(x)], T0, 1, RATE, CFG)
    assert (one(v, "DS", "UXZ") or 0) == pytest.approx(ratio * spectral.SCALE, rel=0.03)


def test_a_minute_needs_95_percent_of_its_samples() -> None:
    x = signal(1, (2.0, 1000.0))
    assert one(spectral.minute_values([trace(x[: 1000 + 5700])], T0, 1, RATE, CFG), "FI", "UXZ") is not None
    assert one(spectral.minute_values([trace(x[: 1000 + 5600])], T0, 1, RATE, CFG), "FI", "UXZ") is None
    gap = [trace(x[:4000]), trace(x[4100:], T0 - 10 + 41)]
    assert one(spectral.minute_values(gap, T0, 1, RATE, CFG), "FI", "UXZ") is not None


def test_a_value_does_not_depend_on_the_window() -> None:
    x = signal(3, (3.0, 800.0), (12.0, 300.0), noise=50)
    whole = spectral.minute_values([trace(x)], T0, 3, RATE, CFG)
    middle = spectral.minute_values([trace(x)], T0 + 60, 1, RATE, CFG)
    for o in spectral.outputs(CFG):
        assert whole[o][1] == middle[o][0]


def test_bands_above_nyquist_are_skipped() -> None:
    v = spectral.minute_values([trace(signal(1, (2.0, 1000.0), rate=20.0), rate=20.0)], T0, 1, 20.0, CFG)
    skipped = spectral.above_nyquist(CFG, 20.0)
    assert ("FI", "UXZ") in skipped and ("DS", "UXZ") in skipped
    for o in spectral.outputs(CFG):
        assert (o in skipped) == (not v[o])


def test_configuration() -> None:
    cfg = spectral.config_from_settings({"ssam": {"low_hz": 1, "high_hz": 16, "bands": 4}})
    assert [e for b in cfg.ssam for e in b] == pytest.approx([1, 2, 2, 4, 4, 8, 8, 16])
    bads: list[dict[str, Any]] = [
        {"ssam": {"low_hz": 1, "high_hz": 16, "bands": 17}},
        {"ssam": {"low_hz": 16, "high_hz": 1, "bands": 4}},
        {"fi": {"lower": [1, 2, 3], "upper": [10, 20]}},
        {"dsar": {"numerator": [8, 4.5], "denominator": [8, 16]}},
        {"fi": {"lower": ["a", "b"], "upper": [10, 20]}},
    ]
    for bad in bads:
        with pytest.raises(ValueError):
            spectral.config_from_settings(bad)


def test_sids() -> None:
    assert spectral.sid("XX", "ST01", spectral.SSAM_LOC, spectral.ssam_channel(10)) == "FDSN:XX_ST01_SS_U_X_A"
    assert spectral.outputs(CFG)[-2:] == [("FI", "UXZ"), ("DS", "UXZ")]
    assert len(spectral.outputs(CFG)) == 18
