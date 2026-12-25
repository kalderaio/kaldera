"""The asl block of a volcano's settings document."""

from __future__ import annotations

import math

import pytest

from asl.settings import tuning, tunings


def test_defaults_and_values() -> None:
    v = {
        "stations": ["XX.A", "XX.B", "XX.C", "XX.D"],
        "location": {"summit": {"lat": -7.54, "lon": 100.44, "elevation_m": 2930}, "vp_km_s": 3.2, "vp_vs": 1.75},
        "asl": {
            "enabled": True,
            "band_hz": [4, 9],
            "q": 80,
            "wave": "body",
            "grid": {"spacing_m": 200},
            "site_factors": {"XX.A": 1.5},
        },
    }
    t = tuning("volcano1", v)
    assert t.active and t.enabled and t.stations == ("XX.A", "XX.B", "XX.C", "XX.D") and t.channel == "HHZ"
    assert t.grid.side == 61 and t.spreading == 1.0 and t.site("XX.A") == 1.5 and t.site("XX.B") == 1.0
    assert t.centre_hz == pytest.approx(6.0) and t.attenuation_per_m == pytest.approx(math.pi * 6 / (80 * 1500))
    assert t.dr.enabled and t.dr.alarm_cm2 == 0 and t.vs_km_s == pytest.approx(3.2 / 1.75)
    assert t.out()["grid"]["side"] == 61 and len(t.signature) == 12


def test_off_without_block_or_summit() -> None:
    all_ = tunings({"a": {"stations": ["XX.A"]}, "b": {"stations": ["XX.A"], "asl": {"enabled": True}}})
    assert not all_["a"].active and not all_["a"].dr.enabled
    assert all_["b"].summit is None and not all_["b"].active
