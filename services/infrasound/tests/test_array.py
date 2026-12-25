"""A synthetic plane wave across a known geometry gives back its back-azimuth and velocity."""

from __future__ import annotations

import math

import numpy as np
import pytest
from synth import ELEMENTS

from infrasound.array import (
    Element,
    angle_diff,
    azimuth_deg,
    beam,
    distance_km,
    estimate,
    geometry,
    plane_wave,
    sliding,
)

GEO = geometry([Element(e["station"], e["lon"], e["lat"]) for e in ELEMENTS])


def test_geometry_is_local_metres_around_the_centre() -> None:
    assert abs(float(GEO.x.mean())) < 1e-6 and abs(float(GEO.y.mean())) < 1e-6
    assert 200 < GEO.aperture_m < 400
    assert azimuth_deg(100.0, 0.0, 100.0, 1.0) == pytest.approx(0.0)
    assert azimuth_deg(100.0, 0.0, 101.0, 0.0) == pytest.approx(90.0)
    assert distance_km(100.0, 0.0, 100.0, 1.0) == pytest.approx(111.19, abs=0.01)
    assert angle_diff(5, 355) == pytest.approx(10) and angle_diff(355, 5) == pytest.approx(-10)


@pytest.mark.parametrize("baz", [0.0, 37.0, 123.0, 181.5, 270.0, 333.0])
@pytest.mark.parametrize("vel", [320.0, 345.0, 400.0])
def test_plane_wave_recovers_back_azimuth_and_velocity(baz: float, vel: float) -> None:
    tr = plane_wave(GEO, 100.0, 20.0, baz, vel, noise=0.05, seed=int(baz + vel))
    from infrasound.array import bandpass

    filt = np.vstack([bandpass(x, 100.0, (0.5, 5.0)) for x in tr])
    est = estimate(filt, 100.0, GEO, GEO.aperture_m / 250 * 1.2)
    assert est is not None
    assert abs(angle_diff(est.baz_deg, baz)) < 1.0
    assert est.velocity_m_s == pytest.approx(vel, rel=0.03)
    assert est.correlation > 0.9 and est.residual_s < 0.01 and est.pairs == 10


def test_sliding_windows_find_the_arrival_and_noise_is_incoherent() -> None:
    tr = plane_wave(GEO, 50.0, 120.0, 210.0, 340.0, at_s=70.0, noise=0.05, seed=4)
    wins, filt = sliding(tr, 50.0, GEO, 20.0, 10.0, (0.5, 5.0))
    assert len(wins) == 11 and filt.shape == tr.shape
    hits = [w for w in wins if w.est is not None and w.est.correlation > 0.8]
    assert hits and all(w.offset_s <= 70 <= w.offset_s + w.length_s for w in hits)
    assert all(abs(angle_diff(w.est.baz_deg, 210.0)) < 2 for w in hits if w.est)
    quiet = [w for w in wins if w.offset_s + w.length_s < 60]
    assert all(w.est is None or w.est.correlation < 0.5 for w in quiet)
    assert max(w.peak for w in hits) > 5 * max(w.peak for w in quiet)


def test_beam_aligns_the_elements() -> None:
    tr = plane_wave(GEO, 100.0, 20.0, 90.0, 340.0)
    t = math.radians(270.0)
    b = beam(tr, 100.0, GEO, math.sin(t) / 340.0, math.cos(t) / 340.0)
    assert float(np.abs(b).max()) == pytest.approx(1.0, abs=0.05)
    wrong = beam(tr, 100.0, GEO, -math.sin(t) / 340.0, -math.cos(t) / 340.0)
    assert float(np.abs(wrong).max()) < 0.8


def test_too_few_or_collinear_elements_give_no_estimate() -> None:
    line = geometry([Element(f"e{i}", 100.0 + i * 0.001, -7.5) for i in range(4)])
    tr = plane_wave(line, 100.0, 20.0, 45.0, 340.0)
    assert estimate(tr, 100.0, line, 2.0) is None
