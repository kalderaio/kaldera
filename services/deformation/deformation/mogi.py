"""Mogi point source in an elastic half-space: forward model and the fit to station velocities.

Positions are metres east and north of the summit, depth metres below it, volume change m³ (or m³/yr for rates).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from scipy.optimize import least_squares

POISSON = 0.25
Array = NDArray[np.float64]


def mogi(
    e: Array | float,
    n: Array | float,
    depth: Array | float,
    dv: Array | float,
    at_e: Array | float,
    at_n: Array | float,
    nu: float = POISSON,
) -> tuple[Array, Array, Array]:
    """Surface displacement (east, north, up) at points (at_e, at_n) of a source; broadcasts over sources."""
    de = np.asarray(at_e) - np.asarray(e)
    dn = np.asarray(at_n) - np.asarray(n)
    r3 = (de**2 + dn**2 + np.asarray(depth) ** 2) ** 1.5
    c = (1 - nu) * np.asarray(dv) / np.pi / r3
    return c * de, c * dn, c * np.asarray(depth) * np.ones_like(de)


def mogi_tilt(e: float, n: float, depth: float, dv: float, at_e: float, at_n: float, nu: float = POISSON) -> float:
    """Radial ground tilt in radians, positive when the ground slopes down away from the source (inflation)."""
    r = float(np.hypot(at_e - e, at_n - n))
    return float(3 * (1 - nu) * dv * depth * r / (np.pi * (r * r + depth * depth) ** 2.5))


@dataclass
class Observation:
    """One station's velocity (m/yr) and 1-sigma, at a position east and north of the summit (m)."""

    station: str
    e: float
    n: float
    ve: float
    vn: float
    vu: float
    se: float
    sn: float
    su: float


@dataclass
class MogiFit:
    """The best source, its 1-sigma, the modelled velocities and the fit's measures."""

    e: float
    n: float
    depth: float
    dv: float
    sigma: tuple[float, float, float, float]
    predicted: list[tuple[float, float, float]]
    wrms: float
    chi2r: float
    variance_reduction: float


def _arrays(obs: list[Observation]) -> tuple[Array, Array, Array, Array]:
    pe = np.array([o.e for o in obs])
    pn = np.array([o.n for o in obs])
    v = np.concatenate([[o.ve for o in obs], [o.vn for o in obs], [o.vu for o in obs]])
    s = np.concatenate([[o.se for o in obs], [o.sn for o in obs], [o.su for o in obs]])
    return pe, pn, v, s


def _grid(
    pe: Array, pn: Array, v: Array, s: Array, ge: Array, gn: Array, gd: Array
) -> tuple[float, float, float, float, float]:
    """Every node of the grid, with the volume change solved by weighted least squares at each (it is linear)."""
    e, n, d = np.meshgrid(ge, gn, gd, indexing="ij")
    e, n, d = e.ravel()[:, None], n.ravel()[:, None], d.ravel()[:, None]
    ue, un, uu = mogi(e, n, d, 1.0, pe[None, :], pn[None, :])
    g = np.concatenate([ue, un, uu], axis=1) / s[None, :]
    y = v / s
    gg = np.sum(g * g, axis=1)
    dv = np.where(gg > 0, (g @ y) / np.where(gg > 0, gg, 1), 0.0)
    chi2 = np.sum((y[None, :] - dv[:, None] * g) ** 2, axis=1)
    k = int(np.argmin(chi2))
    return float(e[k, 0]), float(n[k, 0]), float(d[k, 0]), float(dv[k]), float(chi2[k])


def fit_mogi(obs: list[Observation], depth_min: float, depth_max: float, radius: float = 6000.0) -> MogiFit | None:
    """A coarse grid over position (± radius) and depth, a finer grid around the best node, then a bounded
    Levenberg–Marquardt-style refinement; 1-sigma from the Jacobian, scaled by the reduced chi-square."""
    if len(obs) < 3:
        return None
    pe, pn, v, s = _arrays(obs)
    ge = np.linspace(-radius, radius, 49)
    gd = np.linspace(depth_min, depth_max, 31)
    e0, n0, d0, _, _ = _grid(pe, pn, v, s, ge, ge, gd)
    step = ge[1] - ge[0]
    fe = np.linspace(e0 - step, e0 + step, 21)
    fn = np.linspace(n0 - step, n0 + step, 21)
    dstep = gd[1] - gd[0]
    fd = np.linspace(max(depth_min, d0 - dstep), min(depth_max, d0 + dstep), 21)
    e1, n1, d1, dv1, _ = _grid(pe, pn, v, s, fe, fn, fd)

    def resid(p: Array) -> Array:
        ue, un, uu = mogi(p[0], p[1], p[2], p[3], pe, pn)
        out: Array = (np.concatenate([ue, un, uu]) - v) / s
        return out

    scale = max(1.0, abs(dv1))
    lo = [-radius * 1.5, -radius * 1.5, depth_min, -np.inf]
    hi = [radius * 1.5, radius * 1.5, depth_max, np.inf]
    x0 = np.array([e1, n1, min(max(d1, depth_min + 1e-6), depth_max - 1e-6), dv1])
    sol = least_squares(resid, x0, bounds=(lo, hi), x_scale=[1000.0, 1000.0, 1000.0, scale], method="trf")
    p = sol.x if sol.success and np.sum(sol.fun**2) <= np.sum(resid(x0) ** 2) else x0
    r = resid(p)
    chi2 = float(np.sum(r**2))
    dof = len(v) - 4
    chi2r = chi2 / dof if dof > 0 else 1.0
    jac = _jacobian(resid, p)
    try:
        cov = np.linalg.inv(jac.T @ jac) * max(1.0, chi2r)
        sig = np.sqrt(np.clip(np.diag(cov), 0, None))
    except np.linalg.LinAlgError:
        sig = np.full(4, np.nan)
    ue, un, uu = mogi(p[0], p[1], p[2], p[3], pe, pn)
    w = 1 / s**2
    power = float(np.sum(v**2 * w))
    return MogiFit(
        e=float(p[0]),
        n=float(p[1]),
        depth=float(p[2]),
        dv=float(p[3]),
        sigma=(float(sig[0]), float(sig[1]), float(sig[2]), float(sig[3])),
        predicted=[(float(a), float(b), float(c)) for a, b, c in zip(ue, un, uu, strict=False)],
        wrms=float(np.sqrt(chi2 / np.sum(w))),
        chi2r=chi2r,
        variance_reduction=1 - chi2 / power if power > 0 else 0.0,
    )


def _jacobian(fn: Callable[[Array], Array], p: Array) -> Array:
    base = fn(p)
    h = np.array([5.0, 5.0, 5.0, max(1.0, abs(p[3]) * 1e-5)])
    cols = []
    for k in range(4):
        q = p.copy()
        q[k] += h[k]
        cols.append((fn(q) - base) / h[k])
    return np.column_stack(cols)
