"""The science against known answers: trajectory fits, outliers, Mogi forward and inverse, geodesy."""

from __future__ import annotations

import math

import numpy as np
import pytest

from deformation.fit import DAY, YEAR, Parts, fit_component, remove_model, robust_outliers, weighted_mean
from deformation.geodesy import EN, LonLat, ecef_to_enu, ecef_to_geodetic, from_local, geodetic_to_ecef, to_local
from deformation.mogi import Observation, fit_mogi, mogi, mogi_tilt

T0 = 1.7e9


def days(n: int) -> np.ndarray:
    return T0 + np.arange(n) * DAY


def test_trajectory_recovers_rate_offset_and_step() -> None:
    t = days(400)
    rng = np.random.default_rng(1)
    step_at = t[250] - DAY / 2
    y = 5.0 + 12.0 * (t - t.mean()) / YEAR + 7.5 * (t >= step_at) + rng.normal(0, 1.0, len(t))
    f = fit_component(t, y, np.ones(len(t)), seasonal=False, steps=[step_at])
    assert f is not None
    assert f.rate == pytest.approx(12.0, abs=0.6)
    assert f.steps[0].size == pytest.approx(7.5, abs=0.4)
    assert f.chi2r == pytest.approx(1.0, abs=0.2)
    # sigma: formal × sqrt(chi2r) × 3 for coloured noise
    assert 0.3 < f.rate_sigma < 1.5


def test_seasonal_terms_only_over_0_9_years() -> None:
    t = days(500)
    w = 2 * np.pi * t / YEAR
    y = 3.0 * np.sin(w) + 2.0 * np.cos(2 * w) + 4.0 * (t - t[0]) / YEAR
    f = fit_component(t, y, np.full(len(t), 0.5), seasonal=True, steps=[])
    assert f is not None and f.seasonal
    assert f.rate == pytest.approx(4.0, abs=0.05)
    assert f.x[2] == pytest.approx(3.0, abs=0.05)
    assert f.x[5] == pytest.approx(2.0, abs=0.05)
    short = fit_component(t[:200], y[:200], np.full(200, 0.5), seasonal=True, steps=[])
    assert short is not None and not short.seasonal


def test_step_needs_data_on_both_sides_and_short_series_are_refused() -> None:
    t = days(60)
    y = np.arange(60.0)
    f = fit_component(t, y, np.ones(60), False, [t[-1] + DAY])
    assert f is not None and f.steps == []
    assert fit_component(t[:10], y[:10], np.ones(10), False, []) is None
    assert fit_component(t[:2], y[:2], np.ones(2), False, []) is None


def test_removal_keeps_the_first_epoch_level() -> None:
    t = days(100)
    y = 10 + 36.525 * (t - t[0]) / YEAR
    f = fit_component(t, y, np.ones(100), False, [])
    assert f is not None
    flat = remove_model(t, y, f, trend=True, seasonal=False, steps=False)
    assert np.allclose(flat, y[0], atol=1e-6)
    assert f.at(t[:1], Parts(offset=False, trend=False, seasonal=False, steps=False))[0] == 0


def test_outliers_are_five_scaled_mads_from_the_running_median() -> None:
    t = days(200)
    rng = np.random.default_rng(3)
    y = rng.normal(0, 1, 200) + 0.05 * np.arange(200)
    y[50] += 30
    y[120] -= 25
    out = robust_outliers(t, y)
    assert out[50] and out[120]
    assert out.sum() <= 3


def test_weighted_mean() -> None:
    m, s = weighted_mean([1.0, 3.0], [1.0, 1.0])
    assert m == 2.0 and s == pytest.approx(1 / math.sqrt(2))


def test_mogi_matches_the_closed_form() -> None:
    # On the axis: uz = (1-nu) dV / (pi d^2); at r = d the radial displacement equals the vertical / ... ratio r/d.
    dv, d = 1e6, 2000.0
    ue, un, uu = mogi(0.0, 0.0, d, dv, np.array([0.0, d]), np.array([0.0, 0.0]))
    assert uu[0] == pytest.approx(0.75 * dv / (math.pi * d * d))
    assert ue[1] == pytest.approx(uu[1])  # ur/uz = r/d
    assert un[1] == 0.0
    assert mogi_tilt(0, 0, d, dv, 0, 0) == 0.0
    assert mogi_tilt(0, 0, d, dv, 1000, 0) > 0


@pytest.mark.parametrize(("e", "n", "depth", "dv"), [(250.0, -300.0, 2600.0, 2.0e6), (-1200.0, 800.0, 4500.0, -1.5e6)])
def test_mogi_inverse_recovers_a_synthetic_source(e: float, n: float, depth: float, dv: float) -> None:
    rng = np.random.default_rng(7)
    sites = [(-900, -600), (1800, 2100), (2800, -2000), (-1800, 3300), (1000, -4900), (-3900, -3800), (4500, 1500)]
    obs = []
    for i, (pe, pn) in enumerate(sites):
        ue, un, uu = mogi(e, n, depth, dv, np.array([pe]), np.array([pn]))
        s = (0.5e-3, 0.5e-3, 1.5e-3)
        obs.append(
            Observation(
                f"S{i}",
                pe,
                pn,
                float(ue[0]) + rng.normal(0, s[0]),
                float(un[0]) + rng.normal(0, s[1]),
                float(uu[0]) + rng.normal(0, s[2]),
                *s,
            )
        )
    fit = fit_mogi(obs, 500, 10_000)
    assert fit is not None
    assert fit.e == pytest.approx(e, abs=3 * fit.sigma[0] + 50)
    assert fit.n == pytest.approx(n, abs=3 * fit.sigma[1] + 50)
    assert fit.depth == pytest.approx(depth, abs=3 * fit.sigma[2] + 50)
    assert fit.dv == pytest.approx(dv, rel=0.15)
    assert fit.variance_reduction > 0.95
    assert 0.3 < fit.chi2r < 3


def test_mogi_needs_three_stations() -> None:
    assert fit_mogi([Observation("A", 0, 1000, 0, 0.01, 0.01, 1e-3, 1e-3, 1e-3)] * 2, 500, 10_000) is None


def test_geodesy_round_trips() -> None:
    o = LonLat(100.4457, -7.5407)
    p = to_local(LonLat(100.4621, -7.5216), o)
    q = from_local(p, o)
    assert q.lon == pytest.approx(100.4621, abs=1e-9) and q.lat == pytest.approx(-7.5216, abs=1e-9)
    assert isinstance(p, EN)
    xyz = geodetic_to_ecef(100.4457, -7.5407, 2930.0)
    lon, lat, h = ecef_to_geodetic(xyz)
    assert (lon, lat, h) == pytest.approx((100.4457, -7.5407, 2930.0), abs=1e-6)


def test_ecef_differences_become_east_north_up() -> None:
    ref = geodetic_to_ecef(100.0, -7.5, 100.0)
    up = geodetic_to_ecef(100.0, -7.5, 100.01)
    enu, cov = ecef_to_enu(up, np.eye(3) * 1e-6, ref)
    assert enu == pytest.approx([0, 0, 10.0], abs=1e-3)
    assert np.trace(cov) == pytest.approx(3.0)
