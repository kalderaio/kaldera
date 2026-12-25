"""The failure forecast method (Voight 1988; Kilburn 2003): a precursor accelerating towards failure follows
rate = k (tf − t)^(−p), with p = 1/(α − 1). For α = 2 (p = 1) the inverse rate falls on a straight line that
reaches zero at the failure time tf.

Two fits:
- linear: least squares of 1/rate on time, tf where the line reaches zero, its uncertainty by the delta method
  on the regression's covariance (95 %: 1.96 σ);
- mle: maximum likelihood of the rate law with p fitted (0.5 to 2) or fixed. Event counts are a Poisson process
  (Bell, Naylor and Main 2011), with the expected count of each bin the integral of the rate over it; amplitudes
  (RSAM, DR, deformation rate) have lognormal scatter about the law. The 95 % interval of tf is where the profile
  log-likelihood is within 1.92 of its best.

A hindcast refits on the data up to earlier cut times and reports how its forecasts compare with the final one
(or with the observed failure, when given). Results are decision support, never a prediction to act on alone.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from typing import Any

import numpy as np
from numpy.typing import NDArray
from scipy.optimize import minimize_scalar
from scipy.special import gammaln

Array = NDArray[np.float64]
CHI2_95_HALF = 1.92


@dataclass
class Fit:
    """One fit's forecast; times in hours from the series' reference time."""

    method: str
    ok: bool
    tf_h: float | None = None
    lo_h: float | None = None
    hi_h: float | None = None
    p: float | None = None
    k: float | None = None
    slope: float | None = None
    intercept: float | None = None
    r2: float | None = None
    loglik: float | None = None
    n: int = 0
    reason: str = ""

    def out(self) -> dict[str, Any]:
        """The API form."""
        return {k: (round(v, 6) if isinstance(v, float) and math.isfinite(v) else v) for k, v in asdict(self).items()}


@dataclass
class Hindcast:
    """A fit made on the data up to cut_h."""

    cut_h: float
    tf_h: float | None
    lo_h: float | None
    hi_h: float | None


@dataclass
class Skill:
    """How the hindcasts did."""

    hindcasts: list[Hindcast] = field(default_factory=list)
    reference: str = "final"  # final forecast or observed failure
    coverage: float | None = None  # share of hindcast intervals that contain the reference tf
    median_error_h: float | None = None
    spread_h: float | None = None  # spread of the hindcast tf in the last half
    first_hit_lead_h: float | None = None  # how long before the reference the first containing hindcast was made

    def out(self) -> dict[str, Any]:
        """The API form."""
        d = asdict(self)
        return {k: (round(v, 3) if isinstance(v, float) else v) for k, v in d.items() if k != "hindcasts"} | {
            "hindcasts": [
                {k: (None if v is None else round(v, 3)) for k, v in asdict(h).items()} for h in self.hindcasts
            ]
        }


def linear_fit(t: Array, rate: Array) -> Fit:
    """Least squares of 1/rate on t over the positive rates; tf where the line crosses zero."""
    m = np.isfinite(rate) & (rate > 0) & np.isfinite(t)
    t, inv = t[m], 1.0 / rate[m]
    n = len(t)
    if n < 3:
        return Fit("linear", False, n=n, reason="fewer than three positive rates")
    tm = t.mean()
    sxx = float(((t - tm) ** 2).sum())
    if sxx <= 0:
        return Fit("linear", False, n=n, reason="no time span")
    a = float(((t - tm) * (inv - inv.mean())).sum() / sxx)
    b = float(inv.mean() - a * tm)
    resid = inv - (a * t + b)
    sst = float(((inv - inv.mean()) ** 2).sum())
    r2 = 1 - float((resid**2).sum()) / sst if sst > 0 else 0.0
    if a >= 0:
        return Fit("linear", False, slope=a, intercept=b, r2=r2, n=n, reason="the inverse rate is not falling")
    s2 = float((resid**2).sum()) / max(n - 2, 1)
    var_a = s2 / sxx
    var_b = s2 * (1 / n + tm**2 / sxx)
    cov_ab = -tm * s2 / sxx
    tf = -b / a
    var_tf = (var_b + tf**2 * var_a + 2 * tf * cov_ab) / a**2
    sd = math.sqrt(max(var_tf, 0.0))
    return Fit(
        "linear", True, tf_h=tf, lo_h=tf - 1.96 * sd, hi_h=tf + 1.96 * sd, p=1.0, slope=a, intercept=b, r2=r2, n=n
    )


def _integral(t0: Array, t1: Array, tf: float, p: float) -> Array:
    """∫ (tf − t)^(−p) dt over [t0, t1], every t1 < tf."""
    a, b = tf - t0, tf - t1
    if abs(p - 1) < 1e-9:
        return np.log(a / b)
    q = 1 - p
    return np.asarray((a**q - b**q) / q, dtype=np.float64)


class _Model:
    """Profile likelihood of the rate law for one series."""

    def __init__(self, t: Array, y: Array, bin_h: float, counts: bool) -> None:
        self.counts = counts
        if counts:
            self.t0, self.t1 = t, t + bin_h
            self.y = y
            self.const = float(gammaln(y + 1).sum())
        else:
            m = np.isfinite(y) & (y > 0)
            self.t = t[m] + (bin_h / 2 if bin_h else 0)
            self.ly = np.log(y[m])
        self.end = float(np.max(self.t1 if counts else self.t))

    def loglik(self, tf: float, p: float) -> tuple[float, float]:
        """The best log-likelihood at (tf, p) with k at its optimum, and that k."""
        if self.counts:
            g = _integral(self.t0, self.t1, tf, p)
            sg, sy = float(g.sum()), float(self.y.sum())
            if sg <= 0 or sy <= 0:
                return -math.inf, 0.0
            k = sy / sg
            lam = k * g
            ll = float((self.y * np.log(np.maximum(lam, 1e-300))).sum() - lam.sum()) - self.const
            return ll, k
        x = -p * np.log(tf - self.t)
        lk = float((self.ly - x).mean())
        r = self.ly - x - lk
        s2 = max(float((r**2).mean()), 1e-12)
        n = len(r)
        return -0.5 * n * (math.log(2 * math.pi * s2) + 1), math.exp(lk)

    def profile(self, tf: float, p_fixed: float | None) -> tuple[float, float, float]:
        """The best log-likelihood at tf over p (unless fixed): (loglik, p, k)."""
        if p_fixed is not None:
            ll, k = self.loglik(tf, p_fixed)
            return ll, p_fixed, k
        res = minimize_scalar(
            lambda p: -self.loglik(tf, p)[0], bounds=(0.5, 2.0), method="bounded", options={"xatol": 1e-3}
        )
        p = float(res.x)
        ll, k = self.loglik(tf, p)
        return ll, p, k


def mle_fit(
    t: Array, y: Array, bin_h: float, counts: bool, p_fixed: float | None = None, horizon_h: float | None = None
) -> Fit:
    """Maximum likelihood of rate = k (tf − t)^(−p): tf over a grid after the data, refined, with its profile
    interval."""
    if counts:
        n = int((y > 0).sum())
        if n < 3 or float(y.sum()) < 10:
            return Fit("mle", False, n=n, reason="fewer than ten events")
    elif int((np.isfinite(y) & (y > 0)).sum()) < 4:
        return Fit("mle", False, n=int((y > 0).sum()), reason="fewer than four positive values")
    model = _Model(t, y, bin_h, counts)
    span = max(model.end - float(np.min(t)), bin_h or 1.0)
    horizon = horizon_h or 3 * span
    dt = np.geomspace(span * 1e-3, horizon, 160)
    grid = model.end + dt
    prof = np.array([model.profile(float(tf), p_fixed)[0] for tf in grid])
    if not np.isfinite(prof).any():
        return Fit("mle", False, reason="the likelihood is undefined")
    i = int(np.nanargmax(prof))
    lo_i, hi_i = max(i - 1, 0), min(i + 1, len(grid) - 1)
    res = minimize_scalar(
        lambda tf: -model.profile(tf, p_fixed)[0],
        bounds=(float(grid[lo_i]), float(grid[hi_i])),
        method="bounded",
        options={"xatol": span * 1e-4},
    )
    tf = float(res.x)
    best, p, k = model.profile(tf, p_fixed)
    if i >= len(grid) - 2:
        return Fit(
            "mle", False, p=p, k=k, loglik=best, n=len(y), reason="no failure within the horizon (not accelerating)"
        )
    inside = grid[prof >= best - CHI2_95_HALF]
    lo = float(np.min(inside)) if len(inside) else tf
    hi = float(np.max(inside)) if len(inside) else tf
    hi_open = bool(len(inside)) and hi >= grid[-2]
    return Fit(
        "mle",
        True,
        tf_h=tf,
        lo_h=min(lo, tf),
        hi_h=None if hi_open else max(hi, tf),
        p=p,
        k=k,
        loglik=best,
        n=len(y),
        reason="the upper bound is beyond the horizon" if hi_open else "",
    )


def fit(
    method: str,
    t: Array,
    rate: Array,
    bin_h: float,
    counts: bool,
    p_fixed: float | None = None,
) -> Fit:
    """One method's fit. rate is per hour; counts=True passes rate·bin_h as counts to the likelihood."""
    if method == "linear":
        return linear_fit(t, rate)
    y = np.round(rate * bin_h) if counts else rate
    return mle_fit(t, y, bin_h, counts, p_fixed)


def hindcast(
    method: str,
    t: Array,
    rate: Array,
    bin_h: float,
    counts: bool,
    p_fixed: float | None,
    final: Fit,
    observed_tf_h: float | None,
    cuts: int = 8,
) -> Skill:
    """Refit at cuts evenly spread over the second half of the data, and score them against the observed failure
    (or the final forecast)."""
    sk = Skill(reference="observed" if observed_tf_h is not None else "final")
    if len(t) < 8:
        return sk
    ref = observed_tf_h if observed_tf_h is not None else final.tf_h
    t_end = float(np.max(t)) + bin_h
    t_mid = float(np.min(t)) + (t_end - float(np.min(t))) / 2
    for cut in np.linspace(t_mid, t_end, cuts + 1)[:-1]:
        m = t + bin_h <= cut
        f = fit(method, t[m], rate[m], bin_h, counts, p_fixed)
        sk.hindcasts.append(
            Hindcast(float(cut), f.tf_h if f.ok else None, f.lo_h if f.ok else None, f.hi_h if f.ok else None)
        )
    made = [h for h in sk.hindcasts if h.tf_h is not None]
    if made:
        half = made[len(made) // 2 :]
        sk.spread_h = float(np.std([h.tf_h for h in half])) if len(half) > 1 else 0.0
    if ref is None or not made:
        return sk
    hits = [h for h in made if h.lo_h is not None and h.lo_h <= ref and (h.hi_h is None or ref <= h.hi_h)]
    sk.coverage = len(hits) / len(sk.hindcasts)
    sk.median_error_h = float(np.median([abs(h.tf_h - ref) for h in made]))  # type: ignore[operator]
    if hits:
        sk.first_hit_lead_h = ref - min(h.cut_h for h in hits)
    return sk
