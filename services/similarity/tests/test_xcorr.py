"""The correlation primitives against direct computation."""

from __future__ import annotations

import numpy as np
import pytest

from similarity.xcorr import mad_threshold, many_cc, matrix, pair_cc, peaks, sliding_ncc, stack


def test_pair_cc_finds_the_lag_and_scale_free_value() -> None:
    rng = np.random.default_rng(1)
    a = rng.standard_normal(400)
    b = np.zeros(400)
    b[7:] = 3.0 * a[:-7]  # b is a, 7 samples later and three times larger
    cc, lag = pair_cc(a, b, 20)
    assert lag == 7
    assert cc == pytest.approx(np.dot(a[:-7], a[:-7]) / np.sqrt(np.dot(a, a) * np.dot(a[:-7], a[:-7])), abs=1e-9)
    cc2, lag2 = pair_cc(b, a, 20)
    assert lag2 == -7 and cc2 == pytest.approx(cc)
    assert pair_cc(a, b, 3)[1] != 7  # beyond max_lag the true lag is not found


def test_many_cc_matches_pairwise() -> None:
    rng = np.random.default_rng(2)
    a = rng.standard_normal(300)
    rows = rng.standard_normal((5, 300))
    cc, lag = many_cc(a, rows, 30)
    for i in range(5):
        assert (cc[i], lag[i]) == pytest.approx(pair_cc(a, rows[i], 30))


def test_sliding_ncc_equals_brute_force() -> None:
    rng = np.random.default_rng(3)
    x = rng.standard_normal(3000) * 5 + 100
    t = rng.standard_normal(120)
    got = sliding_ncc(t, x)
    t0 = t - t.mean()
    want = []
    for k in range(len(x) - len(t) + 1):
        w = x[k : k + len(t)] - x[k : k + len(t)].mean()
        want.append(np.dot(t0, w) / np.sqrt(np.dot(t0, t0) * np.dot(w, w)))
    assert np.allclose(got, want, atol=1e-7)
    x[1000 : 1000 + len(t)] = 2 * t + 7
    assert sliding_ncc(t, x)[1000] == pytest.approx(1.0)
    flat = np.zeros(1000)
    assert not np.any(sliding_ncc(t, flat))


def test_stack_shifts_each_station_by_its_moveout() -> None:
    a = np.zeros(100)
    b = np.zeros(100)
    a[30], b[40] = 1.0, 1.0
    mean, count, lanes = stack({"A": a, "B": b}, {"A": 0, "B": 10}, 95)
    assert mean[30] == 1.0 and count[30] == 2
    assert np.isnan(lanes["B"][-5:]).all() and count[-5] == 1


def test_mad_threshold_and_peaks() -> None:
    rng = np.random.default_rng(4)
    x = rng.normal(0, 0.1, 10_000)
    x[[2000, 2005, 7000]] = [0.9, 0.95, 0.8]
    thr, med, mad = mad_threshold(x, 9)
    assert med == pytest.approx(0, abs=0.01) and mad == pytest.approx(0.0674, rel=0.1)
    found = peaks(x, np.full(len(x), 3), {"A": x}, thr, 2, 50)
    assert [p.index for p in found] == [2005, 7000]
    assert found[0].station_cc == {"A": 0.95}
    assert peaks(x, np.full(len(x), 1), {"A": x}, thr, 2, 50) == []


def test_matrix_needs_min_stations() -> None:
    rng = np.random.default_rng(5)
    a = rng.standard_normal(200)
    w = [{"S1": a, "S2": a}, {"S1": a, "S2": -a}, {"S1": a}]
    m, n = matrix(w, 5, 2)
    assert m[0, 1] == pytest.approx(0.0, abs=0.3) or m[0, 1] < 0.6
    assert np.isnan(m[0, 2]) and n[0, 2] == 1 and m[2, 2] == 1.0
