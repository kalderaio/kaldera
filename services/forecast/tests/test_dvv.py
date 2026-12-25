"""Stretching recovers a known dv/v on synthetic correlations; daily correlation finds a known delay."""

from __future__ import annotations

import numpy as np
import pytest

from forecast.dvv import (
    Params,
    correlate_day,
    decode,
    encode,
    lags,
    moving_stack,
    preprocess,
    stretch_many,
    stretching,
    weaver_error,
)

P = Params(band_hz=(0.5, 2.0), fs=20.0, max_lag_s=30.0, coda_s=(5.0, 25.0), max_stretch=0.02)


def coda(seed: int, p: Params = P) -> np.ndarray:
    """A band-limited, decaying, two-sided synthetic correlation function."""
    rng = np.random.default_rng(seed)
    t = lags(p)
    spec = np.fft.rfft(rng.normal(size=len(t)))
    f = np.fft.rfftfreq(len(t), 1 / p.fs)
    spec[(f < p.band_hz[0]) | (f > p.band_hz[1])] = 0
    x = np.fft.irfft(spec, len(t))
    return np.asarray(x * np.exp(-np.abs(t) / 12.0), dtype=np.float64)


def stretched(ref: np.ndarray, dvv: float, p: Params = P) -> np.ndarray:
    t = lags(p)
    return np.asarray(np.interp(t * (1 + dvv), t, ref), dtype=np.float64)


@pytest.mark.parametrize("dvv", [-0.008, -0.001, 0.0, 0.0025, 0.012])
def test_stretching_recovers_known_dvv(dvv: float) -> None:
    ref = coda(1)
    cur = stretched(ref, dvv)
    got, cc = stretching(ref, cur, P)
    assert got == pytest.approx(dvv, abs=1e-4)
    assert cc > 0.99


def test_stretching_in_noise_and_on_one_side() -> None:
    ref = coda(2)
    rng = np.random.default_rng(3)
    days = np.stack([stretched(ref, d) + rng.normal(0, 0.15 * ref.std(), len(ref)) for d in (0.004, -0.006)])
    dvv, coh = stretch_many(ref, days, P)
    assert dvv == pytest.approx([0.004, -0.006], abs=5e-4)
    assert (coh > 0.8).all() and (coh < 1).all()
    auto, _ = stretching(ref, stretched(ref, 0.003), P, auto=True)
    assert auto == pytest.approx(0.003, abs=1e-4)
    assert 0 < weaver_error(0.9, P) < weaver_error(0.5, P)


def test_daily_correlation_finds_the_delay() -> None:
    rng = np.random.default_rng(5)
    fs_in, hours, delay_s = 100.0, 6, 2.0
    n = int(hours * 3600 * fs_in)
    src = rng.normal(size=n + 1000)
    shift = int(delay_s * fs_in)
    a = src[1000 : 1000 + n] + 0.5 * rng.normal(size=n)
    b = src[1000 - shift : 1000 - shift + n] + 0.5 * rng.normal(size=n)
    pa, pb = preprocess(a, fs_in, P), preprocess(b, fs_in, P)
    assert len(pa) == hours * 3600 * P.fs
    cc, used = correlate_day(pa, pb, P)
    assert used == hours * 2
    assert lags(P)[int(np.argmax(cc))] == pytest.approx(delay_s, abs=0.1)
    auto, _ = correlate_day(pa, None, P)
    assert lags(P)[int(np.argmax(auto))] == 0


def test_a_gap_on_an_offset_is_left_out() -> None:
    rng = np.random.default_rng(6)
    fs_in, n = 100.0, 6 * 360000
    src = rng.normal(0, 50, n + 1000)
    a = src[1000 : 1000 + n] + 20000 + 25 * rng.normal(size=n)
    b = src[800 : 800 + n] - 8000 + 25 * rng.normal(size=n)
    gone = slice(2 * 360000, 4 * 360000)
    whole, _ = correlate_day(preprocess(a, fs_in, P), preprocess(b, fs_in, P), P)
    a[gone] = np.nan
    b[gone] = np.nan
    pa = preprocess(a, fs_in, P)
    assert not pa[2 * 72000 + 1 : 4 * 72000 - 1].any() and np.mean(pa[: 2 * 72000] != 0) > 0.99
    cc, used = correlate_day(pa, preprocess(b, fs_in, P), P)
    assert used == 8  # the four half hours without data are not stacked
    assert np.corrcoef(cc, whole)[0, 1] > 0.95
    assert len(preprocess(np.full(1000, np.nan), fs_in, P)) == 0


def test_storage_is_compact_and_faithful() -> None:
    cc = coda(4)
    cc /= np.abs(cc).max()
    blob = encode(cc)
    assert len(blob) < 2 * len(cc)
    assert decode(blob) == pytest.approx(cc, abs=1e-3)


def test_moving_stack() -> None:
    d = np.arange(10.0).reshape(5, 2)
    m = moving_stack(d, 2)
    assert m[0].tolist() == [0.0, 1.0]
    assert m[4].tolist() == [7.0, 8.0]
