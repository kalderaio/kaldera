"""The misfit over grids of candidate sources: least squares with the origin time solved at each node."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .velocity import Homogeneous


@dataclass
class Observations:
    """Picks as arrays: station positions (km, local frame), phases, times (s after a reference), uncertainties."""

    xyz: np.ndarray  # (n, 3)
    phase: list[str]
    t: np.ndarray  # (n,)
    sigma: np.ndarray  # (n,)


def misfit(obs: Observations, model: Homogeneous, nodes: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Chi-square and the best origin time at each node (nodes: (m, 3) km). Weighted least squares in the time."""
    d = np.linalg.norm(nodes[:, None, :] - obs.xyz[None, :, :], axis=2)  # (m, n) km
    speed = np.array([model.speed(p) for p in obs.phase])
    tt = d / speed[None, :]
    w = 1.0 / obs.sigma**2
    t0 = ((obs.t[None, :] - tt) * w[None, :]).sum(axis=1) / w.sum()  # the origin time that minimises chi-square
    res = obs.t[None, :] - t0[:, None] - tt
    chi2 = (res**2 * w[None, :]).sum(axis=1)
    return chi2, t0


def box(center: np.ndarray, half: np.ndarray, step: float, top: float, bottom: float) -> np.ndarray:
    """Nodes on a regular grid around center (km), with up (z) between bottom and top."""
    axes = []
    for i in range(3):
        lo, hi = center[i] - half[i], center[i] + half[i]
        if i == 2:
            lo, hi = max(lo, bottom), min(hi, top)
        n = max(1, round((hi - lo) / step) + 1)
        axes.append(np.linspace(lo, hi, n))
    g = np.meshgrid(*axes, indexing="ij")
    return np.stack([a.ravel() for a in g], axis=1)


@dataclass
class Solution:
    """The best node, its origin time and misfit, and the 1-sigma covariance of the position (km^2)."""

    xyz: np.ndarray
    t0: float
    chi2: float
    cov: np.ndarray


def search(obs: Observations, model: Homogeneous, radius_km: float, top_km: float, bottom_km: float) -> Solution:
    """Nested grid search (1 km, 250 m, 50 m), then the covariance from the likelihood on a 100 m grid."""
    center = np.array([0.0, 0.0, (top_km + bottom_km) / 2])
    half = np.array([radius_km, radius_km, (top_km - bottom_km) / 2])
    best = center
    for step, span in ((1.0, None), (0.25, 1.5), (0.05, 0.35)):
        h = half if span is None else np.array([span, span, span])
        nodes = box(best if span is not None else center, h, step, top_km, bottom_km)
        chi2, _ = misfit(obs, model, nodes)
        best = nodes[int(np.argmin(chi2))]
    chi2_best, t0 = misfit(obs, model, best[None, :])
    # The likelihood around the solution: wide enough for poorly constrained events, fine enough for good ones.
    nodes = box(best, np.array([3.0, 3.0, 3.0]), 0.1, top_km, bottom_km)
    chi2, _ = misfit(obs, model, nodes)
    like = np.exp(-0.5 * (chi2 - chi2.min()))
    like /= like.sum()
    mean = (nodes * like[:, None]).sum(axis=0)
    dev = nodes - mean
    cov = (dev[:, :, None] * dev[:, None, :] * like[:, None, None]).sum(axis=0)
    # A poor fit means the picks are worse than their stated uncertainties: scale the covariance by the reduced
    # chi-square (and never below the grid's spacing), so a badly constrained event does not look precise.
    dof = max(1, len(obs.t) - 4)
    cov *= max(1.0, float(chi2_best[0]) / dof)
    cov += np.eye(3) * 0.05**2 / 12  # the 100 m likelihood grid's own resolution
    return Solution(xyz=best, t0=float(t0[0]), chi2=float(chi2_best[0]), cov=cov)


def ellipse(cov: np.ndarray) -> tuple[float, float, float]:
    """Semi-major and semi-minor axes (km, 1 sigma) and the major axis' azimuth (degrees from north) of the
    horizontal part of a covariance."""
    h = cov[:2, :2]
    vals, vecs = np.linalg.eigh(h)
    major = vecs[:, 1]
    az = float(np.degrees(np.arctan2(major[0], major[1])) % 180)
    return float(np.sqrt(max(vals[1], 0))), float(np.sqrt(max(vals[0], 0))), az
