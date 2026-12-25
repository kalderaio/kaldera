"""The failure forecast recovers tf from synthetic power-law acceleration."""

from __future__ import annotations

import numpy as np
import pytest

from forecast.ffm import fit, hindcast, linear_fit, mle_fit

TF = 240.0  # hours


def counts(tf: float, p: float, k: float, end: float, bin_h: float, seed: int) -> tuple[np.ndarray, np.ndarray]:
    """Poisson counts per bin from rate k (tf − t)^(−p), up to end."""
    rng = np.random.default_rng(seed)
    t0 = np.arange(0.0, end, bin_h)
    t1 = t0 + bin_h
    lam = k * np.log((tf - t0) / (tf - t1)) if p == 1 else k * ((tf - t0) ** (1 - p) - (tf - t1) ** (1 - p)) / (1 - p)
    return t0, rng.poisson(lam).astype(float)


def test_linear_on_exact_inverse_rate() -> None:
    t = np.linspace(0, 200, 50)
    rate = 1.0 / (0.05 * (TF - t))
    f = linear_fit(t, rate)
    assert f.ok and f.tf_h == pytest.approx(TF, abs=1e-6)
    assert f.r2 == pytest.approx(1.0)


def test_linear_on_noisy_counts_brackets_tf() -> None:
    t, n = counts(TF, 1.0, 60.0, 216.0, 6.0, seed=3)
    f = fit("linear", t, n / 6.0, 6.0, counts=True)
    assert f.ok
    assert f.lo_h is not None and f.hi_h is not None
    assert f.lo_h <= TF <= f.hi_h
    assert abs(f.tf_h - TF) < 25  # type: ignore[operator]


@pytest.mark.parametrize("seed", [1, 2, 5])
def test_mle_counts_recovers_tf_and_p(seed: int) -> None:
    t, n = counts(TF, 1.0, 60.0, 216.0, 3.0, seed=seed)
    f = mle_fit(t, n, 3.0, counts=True)
    assert f.ok, f.reason
    assert abs(f.tf_h - TF) < 0.15 * TF  # type: ignore[operator]
    assert f.lo_h is not None and f.lo_h <= TF
    assert f.hi_h is None or f.hi_h >= TF
    assert 0.6 < f.p < 1.5  # type: ignore[operator]
    fixed = mle_fit(t, n, 3.0, counts=True, p_fixed=1.0)
    assert fixed.ok and abs(fixed.tf_h - TF) < 15  # type: ignore[operator]
    assert fixed.lo_h is not None and fixed.lo_h <= TF and (fixed.hi_h is None or fixed.hi_h >= TF)


def test_mle_amplitude_with_other_exponent() -> None:
    rng = np.random.default_rng(11)
    t = np.arange(0.0, 200.0, 1.0)
    rsam = 500 * (TF - t) ** -0.7 * np.exp(rng.normal(0, 0.05, len(t)))
    f = mle_fit(t, rsam, 1.0, counts=False)
    assert f.ok, f.reason
    assert abs(f.tf_h - TF) < 15  # type: ignore[operator]
    assert f.p == pytest.approx(0.7, abs=0.15)


def test_steady_rate_is_not_a_forecast() -> None:
    t = np.arange(0.0, 200.0, 4.0)
    n = np.random.default_rng(4).poisson(8.0, len(t)).astype(float)
    assert not mle_fit(t, n, 4.0, counts=True).ok
    flat = linear_fit(t, np.full(len(t), 2.0))
    assert not flat.ok


def test_hindcast_scores_against_observed_failure() -> None:
    t, n = counts(TF, 1.0, 80.0, 228.0, 4.0, seed=9)
    rate = n / 4.0
    final = fit("linear", t, rate, 4.0, counts=True)
    sk = hindcast("linear", t, rate, 4.0, True, None, final, observed_tf_h=TF)
    assert sk.reference == "observed"
    assert len(sk.hindcasts) == 8
    assert sk.coverage is not None and sk.coverage > 0.3
    assert sk.median_error_h is not None and sk.median_error_h < 60
    assert sk.first_hit_lead_h is not None and sk.first_hit_lead_h > 0
