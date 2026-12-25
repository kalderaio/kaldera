"""Tests of the location: synthetic sources under a synthetic network, located from exact and noisy picks."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
import pytest

from locator import Pick, Station, locate
from locator.geometry import Frame, azimuthal_gap
from locator.locate import Settings

SETTINGS = Settings(summit_lat=-7.5407, summit_lon=100.4457, summit_elevation_m=2930, vp_km_s=2.5, vp_vs=1.73)
FRAME = Frame(SETTINGS.summit_lat, SETTINGS.summit_lon)
# The demo network: a ring around the summit (the registry's demo sites).
STATIONS = {
    f"XX_{c}": Station(f"XX_{c}", lat, lon, el)
    for c, lat, lon, el in [
        ("ST01", -7.5462, 100.4368, 2410),
        ("ST02", -7.5216, 100.4621, 2280),
        ("ST03", -7.559, 100.471, 1900),
        ("ST04", -7.5105, 100.429, 1750),
        ("ST05", -7.585, 100.455, 1150),
        ("ST06", -7.575, 100.41, 1100),
    ]
}
T0 = datetime(2026, 11, 28, 1, 0, 0, tzinfo=timezone.utc)


def synthetic(east: float, north: float, depth_km: float, noise: float = 0.0, seed: int = 0) -> list[Pick]:
    """P and S picks from a source (km east and north of the summit, km below sea level) at T0."""
    rng = np.random.default_rng(seed)
    out = []
    for code, st in STATIONS.items():
        x, y, z = FRAME.to_local(st.latitude, st.longitude, st.elevation_m)
        d = math.dist((x, y, z), (east, north, -depth_km))
        for phase, v in (("P", SETTINGS.vp_km_s), ("S", SETTINGS.vp_km_s / SETTINGS.vp_vs)):
            sigma = noise if phase == "P" else 2 * noise
            dt = d / v + (rng.normal(0, sigma) if noise else 0.0)
            sid = f"FDSN:{code}_00_H_H_Z"
            out.append(Pick(code, sid, phase, T0 + timedelta(seconds=dt)))
    return out


def error_km(loc: dict[str, Any], east: float, north: float, depth_km: float) -> tuple[float, float]:
    o = loc["origin"]
    x, y, _ = FRAME.to_local(o["latitude"], o["longitude"], 0)
    return math.hypot(x - east, y - north), abs(o["depth_km"] - depth_km)


@pytest.mark.parametrize(("east", "north", "depth"), [(0.0, 0.0, -1.0), (0.8, -0.5, 1.5), (-1.2, 1.0, 3.5)])
def test_exact_picks(east: float, north: float, depth: float) -> None:
    loc = locate(synthetic(east, north, depth), STATIONS, SETTINGS)
    assert loc is not None
    h, v = error_km(loc, east, north, depth)
    assert h < 0.06 and v < 0.06  # within the 50 m grid
    o = loc["origin"]
    assert abs((datetime.fromisoformat(o["time"].replace("Z", "+00:00")) - T0).total_seconds()) < 0.03
    assert o["rms_s"] < 0.02 and o["used_phase_count"] == 12 and o["used_station_count"] == 6
    assert o["method"] == "grid-l2-homogeneous-v1" and "homogeneous vp 2.5" in o["earth_model"]
    assert len(loc["arrivals"]) == 12 and all(a["weight"] == 1.0 for a in loc["arrivals"])


def test_noisy_picks_and_uncertainty() -> None:
    errs = []
    for seed in range(8):
        loc = locate(synthetic(0.5, 0.3, 2.0, noise=0.03, seed=seed), STATIONS, SETTINGS)
        assert loc is not None
        h, v = error_km(loc, 0.5, 0.3, 2.0)
        o = loc["origin"]
        # The reported uncertainty covers the true error (3 sigma).
        assert h <= 3 * o["semi_major_km"] + 0.05 and v <= 3 * o["depth_uncertainty_km"] + 0.05
        assert o["semi_minor_km"] <= o["semi_major_km"]
        errs.append(max(h, v))
    assert np.median(errs) < 0.3


def test_outlier_is_dropped() -> None:
    picks = synthetic(0.2, -0.4, 1.0)
    bad = picks[4]
    picks[4] = Pick(bad.station, bad.sid, bad.phase, bad.time + timedelta(seconds=3))
    loc = locate(picks, STATIONS, SETTINGS)
    assert loc is not None
    h, v = error_km(loc, 0.2, -0.4, 1.0)
    assert h < 0.1 and v < 0.1
    assert loc["origin"]["used_phase_count"] == 11
    assert [a["weight"] for a in loc["arrivals"]].count(0.0) == 1


def test_not_enough_picks() -> None:
    picks = [p for p in synthetic(0, 0, 1) if p.station in ("XX_ST01", "XX_ST02")]
    assert locate(picks, STATIONS, SETTINGS) is None  # two stations
    picks = [p for p in synthetic(0, 0, 1) if p.phase == "P"][:3]
    assert locate(picks, STATIONS, SETTINGS) is None  # three phases
    unknown = [Pick("XX_NOPE", "FDSN:XX_NOPE_00_H_H_Z", "P", T0)] * 5
    assert locate(unknown, STATIONS, SETTINGS) is None


def test_settings_and_gap() -> None:
    assert Settings.from_volcano({"id": "volcano1"}) is None
    s = Settings.from_volcano(
        {"location": {"summit": {"lat": -7.5, "lon": 100.4, "elevation_m": 2900}, "vp_km_s": 3.0}}
    )
    assert s is not None and s.vp_km_s == 3.0 and s.vp_vs == 1.73 and s.summit_elevation_m == 2900
    assert azimuthal_gap([0, 90, 180, 270]) == 90
    assert azimuthal_gap([10, 20]) == 350


def test_poor_picks_report_large_uncertainty() -> None:
    """Picks scattered by a second (as emergent onsets are) must not produce a precise-looking location."""
    rng = np.random.default_rng(3)
    picks = [
        Pick(p.station, p.sid, p.phase, p.time + timedelta(seconds=float(rng.normal(0, 1.0))))
        for p in synthetic(0.5, 0.5, -2.5)
        if p.phase == "P"
    ]
    loc = locate(picks, STATIONS, SETTINGS)
    assert loc is not None
    o = loc["origin"]
    assert o["rms_s"] > 0.3
    assert o["semi_major_km"] > 0.5 and o["depth_uncertainty_km"] > 0.3


def test_solution_on_the_edge_is_not_reported() -> None:
    # Sources outside the search volume: the best fit sits on its floor or rim, which is not a minimum.
    assert locate(synthetic(0.0, 0.0, 30.0), STATIONS, SETTINGS) is None
    assert locate(synthetic(25.0, 0.0, 2.0), STATIONS, SETTINGS) is None
    # A real source well inside the volume is still located.
    assert locate(synthetic(0.5, 0.5, 2.0), STATIONS, SETTINGS) is not None
