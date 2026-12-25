"""Back-azimuth and apparent velocity checked against ObsPy's array processing (beamforming on a slowness grid)."""

from __future__ import annotations

import numpy as np
import pytest
from obspy import Stream, Trace, UTCDateTime
from obspy.core.util import AttribDict
from obspy.geodetics import gps2dist_azimuth
from obspy.signal.array_analysis import array_processing
from synth import ELEMENTS, wave_at

from infrasound.array import Element, angle_diff, azimuth_deg, distance_km, geometry, ricker, sliding

RATE = 50.0
ELS = [Element(e["station"], e["lon"], e["lat"]) for e in ELEMENTS]


@pytest.mark.parametrize(("baz", "vel"), [(47.0, 340.0), (133.0, 350.0), (228.0, 330.0), (351.0, 420.0)])
def test_array_result(baz: float, vel: float) -> None:
    geo = geometry(ELS)
    x = wave_at(geo, RATE, round(40 * RATE), baz, vel, 20.0, lambda t: ricker(t, 2.0))
    x = x + np.random.default_rng(2).normal(0, 0.02, x.shape)
    wins, _ = sliding(x, RATE, geo, 20.0, 5.0, (0.5, 5.0))
    ours = next(w.est for w in wins if w.offset_s == 10.0)
    assert ours is not None
    t0 = UTCDateTime(2026, 11, 20)
    st = Stream()
    for e, row in zip(ELS, x, strict=True):
        tr = Trace(row.copy(), header={"sampling_rate": RATE, "starttime": t0, "station": e.sid[-4:]})
        tr.stats.coordinates = AttribDict(latitude=e.lat, longitude=e.lon, elevation=0.0)
        st.append(tr)
    res = array_processing(
        st, win_len=20.0, win_frac=1.0, sll_x=-4.0, slm_x=4.0, sll_y=-4.0, slm_y=4.0, sl_s=0.02, semb_thres=-1e9,
        vel_thres=-1e9, frqlow=0.5, frqhigh=5.0, stime=t0 + 10, etime=t0 + 31, prewhiten=0, coordsys="lonlat",
        timestamp="julsec", method=0,
    )  # fmt: skip
    their_baz, their_vel = res[0][3] % 360, 1000 / res[0][4]
    assert abs(angle_diff(ours.baz_deg, their_baz)) < 1.0  # the grid's step is 0.4°
    assert ours.velocity_m_s == pytest.approx(their_vel, rel=0.015)
    assert abs(angle_diff(ours.baz_deg, baz)) < 0.5 and ours.velocity_m_s == pytest.approx(vel, rel=0.01)


def test_distance_and_azimuth() -> None:
    # A sphere against ObsPy's WGS84 ellipsoid: within 0.6 % and 0.3° over a volcano's network.
    for lon, lat in ((100.5, -7.5), (100.40, -7.60), (100.446, -7.40), (100.30, -7.541)):
        dist, az, _ = gps2dist_azimuth(-7.541, 100.446, lat, lon)
        assert distance_km(100.446, -7.541, lon, lat) == pytest.approx(dist / 1000, rel=0.006)
        assert abs(angle_diff(azimuth_deg(100.446, -7.541, lon, lat), az)) < 0.3
