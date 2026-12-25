"""Synthetic sources with known positions are recovered within the grid spacing."""

from __future__ import annotations

import math
from dataclasses import replace

import numpy as np
import pytest

from asl.geo import distances, make_grid
from asl.locate import locate, log_spreading, surface
from asl.settings import Grid, Tuning
from asl.synth import SUMMIT, amplitudes, ring

NET = ring(8)
BASE = Tuning("v", enabled=True, stations=tuple(s.code for s in NET), grid=Grid(5.0, 100.0), summit=SUMMIT)
SOURCES = [(0.0, 0.0), (-1234.0, 870.0), (2210.0, -1650.0), (650.0, 3020.0), (-2875.0, -2410.0)]


def setup(tune: Tuning) -> tuple[object, np.ndarray]:
    grid = make_grid(tune, NET, None)
    return grid, log_spreading(distances(grid, NET), tune.spreading, tune.attenuation_per_m)


def height(grid: object, e: float, n: float) -> float:
    g = grid  # the source sits on the grid's surface
    i = int(np.argmin((g.e - e) ** 2 + (g.n - n) ** 2))  # type: ignore[attr-defined]
    return float(g.z[i])  # type: ignore[attr-defined]


@pytest.mark.parametrize("wave", ["surface", "body"])
def test_recovers_known_sources_within_spacing(wave: str) -> None:
    tune = replace(BASE, wave=wave, site_factors={"XX.S01": 2.0, "XX.S05": 0.5})
    grid, log_g = setup(tune)
    site = np.array([tune.site(s.code) for s in NET])
    amps = np.stack([amplitudes(tune, NET, e, n, height(grid, e, n), 15.0) for e, n in SOURCES])
    for (e, n), fit in zip(SOURCES, locate(amps, log_g, grid, site, 4), strict=True):  # type: ignore[arg-type]
        assert fit is not None
        assert max(abs(fit.e - e), abs(fit.n - n)) <= tune.grid.spacing_m
        assert fit.a0 == pytest.approx(15.0, rel=0.1)
        assert fit.misfit < 0.02 and fit.stations == 8 and not fit.at_edge


def test_noise_widens_the_ellipse_and_missing_stations_are_left_out() -> None:
    grid, log_g = setup(BASE)
    ones = np.ones(len(NET))
    e, n = -1234.0, 870.0
    z = height(grid, e, n)
    clean = amplitudes(BASE, NET, e, n, z, 10.0)
    noisy = amplitudes(BASE, NET, e, n, z, 10.0, noise=0.3, seed=7)
    gap = clean.copy()
    gap[[1, 4]] = np.nan
    few = clean.copy()
    few[:5] = np.nan
    fc, fn, fg, ff = locate(np.stack([clean, noisy, gap, few]), log_g, grid, ones, 4)  # type: ignore[arg-type]
    assert fc and fn and fg and ff is None
    assert fn.semi_major_m > fc.semi_major_m and fn.misfit > fc.misfit
    assert fg.stations == 6 and math.hypot(fg.e - e, fg.n - n) <= 100
    assert math.hypot(fn.e - e, fn.n - n) < 1500


def test_ignoring_site_factors_biases_the_location() -> None:
    tune = replace(BASE, site_factors={"XX.S02": 4.0})
    grid, log_g = setup(tune)
    e, n = 500.0, -500.0
    amps = amplitudes(tune, NET, e, n, height(grid, e, n), 10.0)[None, :]
    right = locate(amps, log_g, grid, np.array([tune.site(s.code) for s in NET]), 4)[0]  # type: ignore[arg-type]
    wrong = locate(amps, log_g, grid, np.ones(len(NET)), 4)[0]  # type: ignore[arg-type]
    assert right and wrong
    assert math.hypot(right.e - e, right.n - n) <= 100 < math.hypot(wrong.e - e, wrong.n - n)


def test_a_source_outside_the_grid_is_flagged_and_the_surface_has_its_minimum_at_the_fit() -> None:
    grid, log_g = setup(BASE)
    ones = np.ones(len(NET))
    out = amplitudes(BASE, NET, 9000.0, 0.0, 1500.0, 50.0)
    fit = locate(out[None, :], log_g, grid, ones, 4)[0]  # type: ignore[arg-type]
    assert fit is not None and fit.at_edge
    a = amplitudes(BASE, NET, 1000.0, 1000.0, height(grid, 1000.0, 1000.0), 5.0)
    sf = surface(a, log_g, ones)
    f = locate(a[None, :], log_g, grid, ones, 4)[0]  # type: ignore[arg-type]
    assert f is not None and int(np.nanargmin(sf)) == f.node and sf.shape == (grid.size,)  # type: ignore[attr-defined]
