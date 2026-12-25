"""The wavenumber integration against analytic solutions: Aki & Richards' whole-space moment tensor field (eq.
4.29, near, intermediate and far field), the free surface's P and SH conversion coefficients for a half-space
(Lamb's problem in the far field), the Rayleigh wave's speed, and invisible interfaces."""

from __future__ import annotations

import math

import numpy as np
from scipy.signal import butter, hilbert, sosfiltfilt

from momenttensor import greens

SQ3 = math.sqrt(3)


def moment(t: np.ndarray, stf: float) -> np.ndarray:
    """A step in moment smoothed by a unit-area triangle of duration stf starting at 0."""
    h = stf / 2
    out = np.where(t >= stf, 1.0, 0.0)
    out = np.where((t > 0) & (t <= h), t**2 / (2 * h * h), out)
    return np.where((t > h) & (t < stf), 1 - (stf - t) ** 2 / (2 * h * h), out)


def moment_rate(t: np.ndarray, stf: float) -> np.ndarray:
    h = stf / 2
    up = np.where((t > 0) & (t <= h), t / (h * h), 0.0)
    return np.where((t > h) & (t < stf), (stf - t) / (h * h), up)


def whole_space(
    m: np.ndarray, gam: np.ndarray, r: float, a: float, b: float, rho: float, t: np.ndarray, stf: float
) -> np.ndarray:
    """Aki & Richards (2002) eq. 4.29: displacement (north, east, down) of a moment tensor in a whole space."""
    taus = np.linspace(r / a, r / b, 1500)
    near = np.array([np.trapezoid(taus * moment(ti - taus, stf), taus) for ti in t])
    d = np.eye(3)
    g = gam
    u = np.zeros((3, t.size))
    for n in range(3):
        an = aip = ais = afp = afs = 0.0
        for p in range(3):
            for q in range(3):
                an += m[p, q] * (15 * g[n] * g[p] * g[q] - 3 * g[n] * d[p, q] - 3 * g[p] * d[n, q] - 3 * g[q] * d[n, p])
                aip += m[p, q] * (6 * g[n] * g[p] * g[q] - g[n] * d[p, q] - g[p] * d[n, q] - g[q] * d[n, p])
                ais -= m[p, q] * (6 * g[n] * g[p] * g[q] - g[n] * d[p, q] - g[p] * d[n, q] - 2 * g[q] * d[n, p])
                afp += m[p, q] * g[n] * g[p] * g[q]
                afs -= m[p, q] * (g[n] * g[p] - d[n, p]) * g[q]
        u[n] = (
            an * near / (4 * np.pi * rho * r**4)
            + aip * moment(t - r / a, stf) / (4 * np.pi * rho * a**2 * r**2)
            + ais * moment(t - r / b, stf) / (4 * np.pi * rho * b**2 * r**2)
            + afp * moment_rate(t - r / a, stf) / (4 * np.pi * rho * a**3 * r)
            + afs * moment_rate(t - r / b, stf) / (4 * np.pi * rho * b**3 * r)
        )
    return u


def band(x: np.ndarray, lo: float, hi: float, dt: float) -> np.ndarray:
    return np.asarray(sosfiltfilt(butter(4, [lo, hi], "bandpass", fs=1 / dt, output="sos"), x, axis=-1))


def test_whole_space_matches_aki_richards_for_a_general_tensor() -> None:
    a, b, rho = 4000.0, 2300.0, 2500.0
    earth = greens.Earth((3000.0,), (a, a), (b, b), (rho, rho))
    zs, up, r, az = 6000.0, 4000.0, 5000.0, 30.0
    dt, nt, stf = 0.02, 1024, 0.2
    g = greens.compute(earth, zs, np.array([r]), greens.Grid(dt=dt, nt=nt, stf_s=stf, f_max=10.0), False, up)[0]
    rng = np.random.default_rng(7)
    mm = rng.normal(size=(3, 3))
    mm = (mm + mm.T) * 1e15
    m6 = np.array([mm[0, 0], mm[1, 1], mm[2, 2], mm[0, 1], mm[0, 2], mm[1, 2]])
    zrt = greens.combine(g, m6, az)
    dist = math.hypot(r, up)
    ph = math.radians(az)
    gam = np.array([r * math.cos(ph), r * math.sin(ph), -up]) / dist
    t = np.arange(nt) * dt
    ned = whole_space(mm, gam, dist, a, b, rho, t, stf)
    er, et = np.array([math.cos(ph), math.sin(ph), 0]), np.array([-math.sin(ph), math.cos(ph), 0])
    want = np.stack([-ned[2], er @ ned, et @ ned])
    keep = slice(0, int(6 / dt))
    for i in range(3):
        x, y = band(zrt[i], 0.2, 4, dt)[keep], band(want[i], 0.2, 4, dt)[keep]
        assert np.linalg.norm(x - y) / np.linalg.norm(y) < 0.01, "ZRT"[i]


def _half_space(zs: float, dists: np.ndarray, surface: bool) -> np.ndarray:
    a = 6000.0
    hs = greens.Earth((), (a,), (a / SQ3,), (2700.0,))
    grid = greens.Grid(dt=0.01, nt=1024, stf_s=0.04, f_max=25.0)
    return greens.compute(hs, zs, dists, grid, surface, zs)


def test_free_surface_doubles_vertical_p_and_any_sh() -> None:
    zs, x = 20000.0, 12000.0
    g = _half_space(zs, np.array([1.0, x]), True)
    ws = _half_space(zs, np.array([1.0, x]), False)
    dt = 0.01
    a, b = 6000.0, 6000.0 / SQ3

    def peak(s: np.ndarray, t: float) -> float:
        return float(np.abs(band(s, 2, 8, dt)[int((t - 1) / dt) : int((t + 1) / dt)]).max())

    assert abs(peak(g[0, 3], zs / a) / peak(ws[0, 3], zs / a) - 2) < 0.01
    ts = math.hypot(x, zs) / b
    for c in (8, 9):  # TSS, TDS
        assert abs(peak(g[1, c], ts) / peak(ws[1, c], ts) - 2) < 0.01


def test_free_surface_conversion_of_oblique_p() -> None:
    zs, x = 20000.0, 12000.0
    a, b = 6000.0, 6000.0 / SQ3
    g = _half_space(zs, np.array([x]), True)[0]
    ws = _half_space(zs, np.array([x]), False)[0]
    dist = math.hypot(x, zs)
    p = x / dist / a
    ea, eb = math.sqrt(1 / a**2 - p**2), math.sqrt(1 / b**2 - p**2)
    rp = (1 / b**2 - 2 * p * p) ** 2 + 4 * p * p * ea * eb
    uz = 2 * a * ea * (1 / b**2 - 2 * p * p) / (b**2 * rp)
    ur = 4 * a * p * ea * eb / (b**2 * rp)
    dt = 0.01
    win = slice(int((dist / a - 1) / dt), int((dist / a + 1) / dt))
    along_ray = np.hypot(band(ws[3], 2, 8, dt), band(ws[7], 2, 8, dt))[win].max()
    assert abs(np.abs(band(g[3], 2, 8, dt)[win]).max() / along_ray - uz) < 0.01
    assert abs(np.abs(band(g[7], 2, 8, dt)[win]).max() / along_ray - ur) < 0.01


def test_rayleigh_wave_travels_at_lambs_speed() -> None:
    b = 2000.0
    hs = greens.Earth((), (b * SQ3,), (b,), (2500.0,))
    r = 30000.0
    g = greens.compute(hs, 1000.0, np.array([r]), greens.Grid(dt=0.05, nt=1024, stf_s=0.2, f_max=4.0))[0]
    env = np.abs(hilbert(band(g[3], 0.3, 1.0, 0.05)))
    arrival = float(np.argmax(env)) * 0.05
    assert abs(arrival - r / (0.9194 * b)) < 0.03 * r / (0.9194 * b)


def test_interfaces_without_contrast_change_nothing() -> None:
    a, b, rho = 5000.0, 2900.0, 2600.0
    hs = greens.Earth((), (a,), (b,), (rho,))
    layered = greens.Earth((1500.0, 2000.0, 4000.0), (a,) * 4, (b,) * 4, (rho,) * 4)
    grid = greens.Grid(dt=0.05, nt=256, stf_s=0.1, f_max=4.0)
    d = np.array([3000.0, 9000.0])
    x, y = greens.compute(hs, 5000.0, d, grid), greens.compute(layered, 5000.0, d, grid)
    assert np.abs(x - y).max() < 1e-9 * np.abs(x).max()


def test_layered_model_is_finite_and_causal() -> None:
    earth = greens.Earth((800.0, 2500.0), (2000.0, 3500.0, 6000.0), (1000.0, 2000.0, 3460.0), (2000.0, 2400.0, 2700.0))
    grid = greens.Grid(dt=0.1, nt=512, stf_s=0.2, f_max=2.5, t0=-5.0)
    g = greens.compute(earth, 3000.0, np.array([10000.0]), grid)[0]
    assert np.isfinite(g).all()
    first_p = 10000.0 / 6000.0  # nothing arrives before the fastest possible path
    before = g[:, : int((5.0 + 0.8 * first_p) / 0.1)]
    assert np.abs(before).max() < 0.02 * np.abs(g).max()
