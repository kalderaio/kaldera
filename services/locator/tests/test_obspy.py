"""The locator's flat earth checked against ObsPy's WGS84 distances and azimuths."""

from __future__ import annotations

import math

import pytest
from obspy.geodetics import gps2dist_azimuth

from locator.geometry import Frame, azimuth_deg


@pytest.mark.parametrize("lat0", [-45.0, -7.5, 0.0, 38.0, 64.0])
def test_flat_earth(lat0: float) -> None:
    f = Frame(lat0, 100.0)
    for east in (-20.0, -3.0, 0.0, 8.0, 20.0):
        for north in (-20.0, -2.0, 5.0, 20.0):
            lat, lon = f.to_geo(east, north)
            assert f.to_local(lat, lon, 0)[:2] == pytest.approx((east, north), abs=1e-9)
            dist, az, _ = gps2dist_azimuth(lat0, 100.0, lat, lon)
            assert math.hypot(east, north) == pytest.approx(dist / 1000, rel=0.007)
            assert abs((azimuth_deg(east, north) - az + 180) % 360 - 180) < 0.5
