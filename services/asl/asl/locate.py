"""Amplitude source location by grid search.

The amplitude at station i from a source at node g is A_i = A0 * S_i * exp(-B r_gi) / r_gi^n: S_i the station's
site factor, r the slant distance (km in the spreading term), n = 0.5 for surface waves or 1 for body waves, and
B = pi f / (Q beta) for anelastic attenuation. In log amplitude, A0 at each node is the mean of the stations'
residuals, and the misfit the sum of their squares about it. All windows and nodes are fitted together with matrix
products; a station without an amplitude in a window is left out of that window.

The uncertainty comes from the misfit surface: each node is weighted by exp(-(SSR - SSR_min) / (2 sigma^2)), with
sigma^2 the best node's residual variance (at least FLOOR^2), and the weighted covariance of east and north gives the
1-sigma ellipse.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from .geo import Array, GridNodes

FLOOR = 0.05  # log-amplitude noise floor, about 5 %
LN10 = math.log(10.0)


def log_spreading(dist_m: Array, spreading: float, attenuation_per_m: float) -> Array:
    """log of exp(-B r) / r_km^n."""
    return -attenuation_per_m * dist_m - spreading * np.log(dist_m / 1000.0)


@dataclass(frozen=True)
class Fit:
    """The best node of one window, with its uncertainty."""

    node: int
    e: float
    n: float
    z: float
    a0: float  # amplitude at 1 km without attenuation, in the units of the input amplitudes
    misfit: float  # rms of the log10 residuals
    stations: int
    semi_major_m: float
    semi_minor_m: float
    azimuth_deg: float  # of the major axis, clockwise from north
    at_edge: bool


def ellipse(e: Array, n: Array, w: Array, floor_m: float) -> tuple[float, float, float, float, float]:
    """Weighted mean east and north, and the 1-sigma ellipse (major, minor, azimuth of the major axis)."""
    sw = float(w.sum())
    me, mn = float((w * e).sum() / sw), float((w * n).sum() / sw)
    de, dn = e - me, n - mn
    cee = float((w * de * de).sum() / sw)
    cnn = float((w * dn * dn).sum() / sw)
    cen = float((w * de * dn).sum() / sw)
    vals, vecs = np.linalg.eigh(np.array([[cee, cen], [cen, cnn]]))
    major, minor = math.sqrt(max(vals[1], 0.0)), math.sqrt(max(vals[0], 0.0))
    ve, vn = float(vecs[0, 1]), float(vecs[1, 1])
    az = math.degrees(math.atan2(ve, vn)) % 180.0
    return me, mn, max(major, floor_m), max(minor, floor_m), az


def locate(
    amps: Array,
    log_g: Array,
    grid: GridNodes,
    site: Array,
    min_stations: int,
) -> list[Fit | None]:
    """The best node of each window. amps is [windows, stations] (NaN or <= 0 where missing), log_g is
    [nodes, stations] from log_spreading, site is [stations]. A window with fewer than min_stations is None."""
    a = np.asarray(amps, dtype=np.float64)
    ok = np.isfinite(a) & (a > 0)
    m = ok.astype(np.float64)
    la = np.where(ok, np.log(np.where(ok, a, 1.0)) - np.log(site)[None, :], 0.0)
    k = m.sum(axis=1)
    ma2 = (m * la * la).sum(axis=1)
    ma = (m * la).sum(axis=1)
    mag = (m * la) @ log_g.T
    mg2 = m @ (log_g * log_g).T
    mg = m @ log_g.T
    kk = np.maximum(k, 1.0)[:, None]
    s1 = ma[:, None] - mg
    ssr = np.maximum(ma2[:, None] - 2 * mag + mg2 - s1 * s1 / kk, 0.0)
    best = np.argmin(ssr, axis=1)
    out: list[Fit | None] = []
    floor_m = grid.spacing / 2
    for t in range(a.shape[0]):
        kt = int(k[t])
        if kt < max(min_stations, 3):
            out.append(None)
            continue
        g = int(best[t])
        smin = float(ssr[t, g])
        sigma2 = max(smin / max(kt - 3, 1), FLOOR * FLOOR)
        w = np.exp(-(ssr[t] - smin) / (2 * sigma2))
        _, _, major, minor, az = ellipse(grid.e, grid.n, w, floor_m)
        log_a0 = float(s1[t, g] / kt)
        out.append(
            Fit(
                node=g,
                e=float(grid.e[g]),
                n=float(grid.n[g]),
                z=float(grid.z[g]),
                a0=math.exp(log_a0),
                misfit=math.sqrt(smin / kt) / LN10,
                stations=kt,
                semi_major_m=major,
                semi_minor_m=minor,
                azimuth_deg=az,
                at_edge=grid.edge(g),
            )
        )
    return out


def surface(amps: Array, log_g: Array, site: Array) -> Array:
    """The misfit (rms log10 residual) at every node for one window's amplitudes [stations]."""
    a = np.asarray(amps, dtype=np.float64)
    ok = np.isfinite(a) & (a > 0)
    if ok.sum() < 3:
        return np.full(log_g.shape[0], np.nan)
    la = np.log(a[ok]) - np.log(site[ok])
    r = la[None, :] - log_g[:, ok]
    r = r - r.mean(axis=1, keepdims=True)
    return np.asarray(np.sqrt((r * r).mean(axis=1)) / LN10, dtype=np.float64)
