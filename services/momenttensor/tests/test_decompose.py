"""Double couples, the ISO/CLVD/DC decomposition, nodal planes, axes and Mw."""

from __future__ import annotations

import math

import numpy as np
import pytest

from momenttensor import decompose as d


def same_plane(a: tuple[float, float, float], b: tuple[float, float, float]) -> bool:
    ds = abs((a[0] - b[0] + 180) % 360 - 180)
    dr = abs((a[2] - b[2] + 180) % 360 - 180)
    return ds < 0.1 and abs(a[1] - b[1]) < 0.1 and dr < 0.1


@pytest.mark.parametrize("sdr", [(30, 60, -80), (200, 70, 10), (120, 45, 90), (0, 90, 0), (315, 20, 170)])
def test_double_couple_round_trip(sdr: tuple[float, float, float]) -> None:
    m = d.double_couple(*sdr, m0=3e13)
    x = d.decompose(m)
    assert x.dc == pytest.approx(1, abs=1e-9)
    assert x.iso == pytest.approx(0, abs=1e-9) and x.clvd == pytest.approx(0, abs=1e-9)
    assert x.m0 == pytest.approx(3e13, rel=1e-9)
    assert same_plane(x.plane1, sdr) or same_plane(x.plane2, sdr)
    back = d.decompose(d.double_couple(*x.plane1, m0=1))
    assert same_plane(back.plane1, x.plane1) or same_plane(back.plane2, x.plane1)
    other = d.double_couple(*x.plane2, m0=3e13)
    assert np.allclose(other, m, atol=1e-3 * 3e13)  # planes are rounded to 0.01°


def test_vectorised_double_couples_match() -> None:
    many = d.double_couples(np.array([30.0]), np.array([60.0]), np.array([-80.0]))
    assert np.allclose(many[0], d.double_couple(30, 60, -80))


def test_vavrycuk_fractions() -> None:
    explosion = d.decompose(np.array([1.0, 1, 1, 0, 0, 0]))
    assert (explosion.iso, explosion.clvd, explosion.dc) == pytest.approx((1, 0, 0))
    implosion = d.decompose(np.array([-2.0, -2, -2, 0, 0, 0]))
    assert implosion.iso == pytest.approx(-1)
    clvd = d.decompose(np.array([-1.0, -1, 2, 0, 0, 0]))
    assert (clvd.iso, clvd.clvd, clvd.dc) == pytest.approx((0, 1, 0))
    assert d.decompose(np.array([1.0, 1, -2, 0, 0, 0])).clvd == pytest.approx(-1)
    mixed = d.decompose(np.array([0.5, 0, -1.5, 0, 0, 0]) + np.array([1.0, 1, 1, 0, 0, 0]) * 0.2)
    assert abs(mixed.iso) + abs(mixed.clvd) + mixed.dc == pytest.approx(1)
    # eigenvalues (2, 1, 0): ISO 1, deviatoric (1, 0, -1) a pure DC of 1
    two = d.decompose(np.array([2.0, 1, 0, 0, 0, 0]))
    assert (two.iso, two.clvd, two.dc) == pytest.approx((0.5, 0, 0.5))


def test_axes_of_a_strike_slip() -> None:
    x = d.decompose(d.double_couple(0, 90, 0, 1e12))
    assert x.p["plunge"] == pytest.approx(0, abs=1e-6) and x.t["plunge"] == pytest.approx(0, abs=1e-6)
    assert {round(x.p["trend"]) % 180, round(x.t["trend"]) % 180} == {45, 135}
    assert x.n["plunge"] == pytest.approx(90, abs=1e-6)
    assert x.t["length"] == pytest.approx(1e12) and x.p["length"] == pytest.approx(-1e12)


def test_axes_of_a_thrust() -> None:
    x = d.decompose(d.double_couple(90, 45, 90))
    assert x.t["plunge"] == pytest.approx(90, abs=1e-6)
    assert x.p["plunge"] == pytest.approx(0, abs=1e-6)
    assert round(x.p["trend"]) % 180 == 0


def test_use_and_mw() -> None:
    m = np.array([1.0, 2, 3, 4, 5, 6])
    assert np.allclose(d.from_use(d.to_use(m)), m)
    assert list(d.to_use(m)) == [3, 1, 2, 5, -6, -4]
    assert d.mw(10 ** (9.1 + 1.5 * 2.6)) == pytest.approx(2.6)
    assert math.isnan(d.mw(0))
