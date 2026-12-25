"""Trajectory model of a position component and robust outliers.

Per component: an offset, a linear rate, annual and semi-annual terms (only over 0.9 years or more) and a Heaviside
step at each event that asks for one, by weighted least squares. Times are seconds since 1970 (UTC), values mm.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

DAY = 86_400.0
YEAR = 365.25 * DAY
# Daily GNSS noise is coloured: a white-noise rate sigma is too small by a factor of about two to five.
COLOURED_NOISE_FACTOR = 3.0
MIN_FIT_DAYS = 30
SEASONAL_MIN_YEARS = 0.9

Array = NDArray[np.float64]


@dataclass(frozen=True)
class Parts:
    """Which parts of a fitted model to evaluate."""

    offset: bool = True
    trend: bool = True
    seasonal: bool = True
    steps: bool = True


ALL = Parts()


@dataclass
class StepEstimate:
    """An estimated offset at a time."""

    at: float
    size: float
    sigma: float


@dataclass
class ComponentFit:
    """A fitted trajectory of one component."""

    x: Array
    cov: Array
    tm: float
    seasonal: bool
    step_times: list[float]
    rate: float  # mm/yr
    rate_sigma: float
    chi2r: float
    wrms: float
    n: int
    residuals: Array  # observed − model at the epochs fitted

    @property
    def steps(self) -> list[StepEstimate]:
        """The estimated offsets, in time order."""
        k0 = 6 if self.seasonal else 2
        scale = np.sqrt(max(1.0, self.chi2r))
        return [
            StepEstimate(at, float(self.x[k0 + k]), float(np.sqrt(self.cov[k0 + k, k0 + k]) * scale))
            for k, at in enumerate(self.step_times)
        ]

    def design(self, t: Array) -> Array:
        """The design matrix rows at times t."""
        return design(t, self.tm, self.seasonal, self.step_times)

    def at(self, t: Array, parts: Parts = ALL) -> Array:
        """The model, or only some of its parts, at times t."""
        a = self.design(np.asarray(t, dtype=float))
        mask = np.zeros(len(self.x), dtype=bool)
        mask[0] = parts.offset
        mask[1] = parts.trend
        if self.seasonal:
            mask[2:6] = parts.seasonal
        k0 = 6 if self.seasonal else 2
        mask[k0:] = parts.steps
        out: Array = a[:, mask] @ self.x[mask]
        return out


def design(t: Array, tm: float, seasonal: bool, steps: Sequence[float]) -> Array:
    """Columns: offset, rate (per year from tm), [sin, cos annual, sin, cos semi-annual], one Heaviside per step."""
    cols = [np.ones_like(t), (t - tm) / YEAR]
    if seasonal:
        w = 2 * np.pi * t / YEAR
        cols += [np.sin(w), np.cos(w), np.sin(2 * w), np.cos(2 * w)]
    cols += [(t >= s).astype(float) for s in steps]
    return np.column_stack(cols)


def fit_component(
    t: Array,
    y: Array,
    s: Array,
    seasonal: bool,
    steps: Sequence[float],
    keep: NDArray[np.bool_] | None = None,
) -> ComponentFit | None:
    """Weighted least squares of the trajectory; None with fewer than three epochs or under 15 days spanned."""
    t, y, s = np.asarray(t, float), np.asarray(y, float), np.asarray(s, float)
    ok = np.isfinite(y) & (s > 0)
    if keep is not None:
        ok &= keep
    tt, yy, ss = t[ok], y[ok], s[ok]
    if len(tt) < 3 or tt[-1] - tt[0] < MIN_FIT_DAYS * DAY * 0.5:
        return None
    tm = (tt[0] + tt[-1]) / 2
    # A step is estimated only when data lie on both sides of it.
    used = sorted(a for a in set(steps) if (tt < a).any() and (tt >= a).any())
    seas = seasonal and tt[-1] - tt[0] >= SEASONAL_MIN_YEARS * YEAR
    a = design(tt, tm, seas, used)
    if len(tt) < a.shape[1]:
        return None
    w = 1 / ss
    aw, yw = a * w[:, None], yy * w
    n_mat = aw.T @ aw
    try:
        cov = np.linalg.inv(n_mat)
    except np.linalg.LinAlgError:
        return None
    if not np.all(np.isfinite(cov)):
        return None
    x = cov @ (aw.T @ yw)
    res = yy - a @ x
    dof = len(tt) - a.shape[1]
    chi2r = float(np.sum((res / ss) ** 2) / dof) if dof > 0 else 1.0
    wrms = float(np.sqrt(np.sum(res**2 / ss**2) / np.sum(1 / ss**2)))
    rate_sigma = float(np.sqrt(cov[1, 1]) * np.sqrt(max(1.0, chi2r)) * COLOURED_NOISE_FACTOR)
    return ComponentFit(x, cov, tm, seas, used, float(x[1]), rate_sigma, chi2r, wrms, len(tt), res)


def remove_model(t: Array, y: Array, fit: ComponentFit | None, trend: bool, seasonal: bool, steps: bool) -> Array:
    """The series with the chosen parts of its model taken out, keeping its level at the first epoch."""
    if fit is None or not (trend or seasonal or steps) or len(t) == 0:
        return y
    parts = Parts(offset=False, trend=trend, seasonal=seasonal, steps=steps)
    m = fit.at(t, parts)
    out: Array = y - (m - m[0])
    return out


def robust_outliers(t: Array, y: Array, k: float = 5.0, half_days: float = 7.0) -> NDArray[np.bool_]:
    """Epochs more than k scaled median absolute deviations from a running median (± half_days)."""
    t, y = np.asarray(t, float), np.asarray(y, float)
    n = len(y)
    out = np.zeros(n, dtype=bool)
    if n < 3:
        return out
    lo = np.searchsorted(t, t - half_days * DAY, side="left")
    hi = np.searchsorted(t, t + half_days * DAY, side="right")
    resid = np.array([y[i] - np.median(y[lo[i] : hi[i]]) for i in range(n)])
    mad = 1.4826 * float(np.median(np.abs(resid)))
    if mad <= 0:
        mad = 1.0
    return np.abs(resid) > k * mad


def weighted_mean(v: Sequence[float], s: Sequence[float]) -> tuple[float, float]:
    """The inverse-variance weighted mean and its sigma."""
    w = 1 / np.asarray(s, float) ** 2
    return float(np.sum(w * np.asarray(v, float)) / np.sum(w)), float(np.sqrt(1 / np.sum(w)))
