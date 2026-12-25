"""Ambient-noise monitoring: daily cross-correlations (a station pair) or autocorrelations (one channel), and the
relative velocity change dv/v from the stretching method.

Each day of each station is detrended, band-passed, decimated to the working rate, clipped at 3 RMS against
earthquakes and transients (then one-bit), and whitened in the band. The day is cut into windows; each window's
correlation is computed in the frequency domain and the windows are stacked into the day's correlation function,
kept only to ±max_lag_s. A day is stored as float16, compressed: a few kilobytes per pair.

Stretching (Sens-Schönfelder and Wegler 2006): a homogeneous velocity change dv/v moves every arrival in the coda by
dt/t = −dv/v, so the current correlation is the reference stretched in time: cur(t) = ref(t (1 + dv/v)). The
reference (the stack of the reference days) is stretched over a grid of trial values and correlated with each day's
moving stack in the coda window, on both sides for a pair; the best trial, refined by a parabola, is dv/v, and its
correlation coefficient is the coherence. The error follows Weaver et al. (2011).
"""

from __future__ import annotations

import math
import zlib
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from scipy.signal import butter, decimate, sosfiltfilt

Array = NDArray[np.float64]


@dataclass(frozen=True)
class Params:
    """How correlations are made and measured."""

    band_hz: tuple[float, float] = (0.5, 2.0)
    fs: float = 20.0
    window_s: float = 1800.0
    max_lag_s: float = 30.0
    coda_s: tuple[float, float] = (5.0, 25.0)
    max_stretch: float = 0.02
    stack_days: int = 5


MIN_PRESENT = 0.9  # share of a window's samples that must be data for it to be correlated


def preprocess(x: Array, fs_in: float, p: Params) -> Array:
    """One day of one channel, ready to correlate at p.fs. Gaps (NaN) come back as zeros: the sign that is kept of
    every other sample would otherwise turn the filter's ringing in a gap into full-size noise."""
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    have = np.isfinite(x)
    if n < 10 or have.sum() < 10:
        return np.zeros(0)
    if not have.all():
        at = np.arange(n)
        x = np.interp(at, at[have], x[have])
    x = x - np.mean(x)
    tt = np.arange(n)
    slope = np.polyfit(tt, x, 1)[0] if n > 1 else 0.0
    x = x - slope * (tt - tt.mean())
    lo, hi = p.band_hz
    pre_hi = min(0.45 * p.fs, 2.5 * hi)
    sos = butter(4, [max(lo / 2, 0.01), pre_hi], btype="band", fs=fs_in, output="sos")
    x = sosfiltfilt(sos, x)
    q = max(1, round(fs_in / p.fs))
    for d in (10, 5, 4, 3, 2):
        while q > 1 and q % d == 0:
            x = decimate(x, d, ftype="fir", zero_phase=True)
            q //= d
    if q > 1:
        x = decimate(x, q, ftype="fir", zero_phase=True)
    rms = float(np.sqrt(np.mean(x**2))) or 1.0
    out = np.sign(np.clip(x, -3 * rms, 3 * rms))
    out[~have[np.minimum(np.round(np.arange(len(out)) * n / len(out)).astype(np.int64), n - 1)]] = 0.0
    return np.asarray(out, dtype=np.float64)


def whiten(spec: NDArray[np.complex128], freqs: Array, band: tuple[float, float]) -> NDArray[np.complex128]:
    """Unit amplitude in the band, cosine tapers a quarter band wide outside it, zero elsewhere."""
    lo, hi = band
    w = (hi - lo) / 4
    amp = np.zeros(len(freqs))
    amp[(freqs >= lo) & (freqs <= hi)] = 1.0
    left = (freqs >= lo - w) & (freqs < lo)
    amp[left] = 0.5 * (1 - np.cos(np.pi * (freqs[left] - (lo - w)) / w))
    right = (freqs > hi) & (freqs <= hi + w)
    amp[right] = 0.5 * (1 + np.cos(np.pi * (freqs[right] - hi) / w))
    return np.asarray(amp * np.exp(1j * np.angle(spec)), dtype=np.complex128)


def correlate_day(a: Array, b: Array | None, p: Params) -> tuple[Array, int]:
    """The day's stacked correlation of a with b (b None: autocorrelation), lags −max_lag..max_lag at p.fs, and the
    number of windows stacked."""
    win = round(p.window_s * p.fs)
    lag = round(p.max_lag_s * p.fs)
    n = min(len(a), len(b)) if b is not None else len(a)
    nfft = 1 << math.ceil(math.log2(2 * win))
    freqs = np.fft.rfftfreq(nfft, 1 / p.fs)
    stack = np.zeros(2 * lag + 1)
    used = 0
    for start in range(0, n - win + 1, win):
        wa = a[start : start + win]
        if np.mean(wa != 0) < MIN_PRESENT:
            continue
        fa = whiten(np.fft.rfft(wa, nfft), freqs, p.band_hz)
        if b is None:
            fb = fa
        else:
            wb = b[start : start + win]
            if np.mean(wb != 0) < MIN_PRESENT:
                continue
            fb = whiten(np.fft.rfft(wb, nfft), freqs, p.band_hz)
        cc = np.fft.irfft(np.conj(fa) * fb, nfft)
        cc = np.concatenate([cc[-lag:], cc[: lag + 1]])
        peak = float(np.max(np.abs(cc))) or 1.0
        stack += cc / peak
        used += 1
    if used:
        stack /= used
    return stack, used


def lags(p: Params) -> Array:
    """The lag of each correlation sample, seconds."""
    lag = round(p.max_lag_s * p.fs)
    return np.arange(-lag, lag + 1) / p.fs


def encode(cc: Array) -> bytes:
    """A correlation function as compressed float16."""
    return zlib.compress(np.asarray(cc, dtype="<f2").tobytes(), 6)


def decode(blob: bytes) -> Array:
    """The inverse of encode."""
    return np.frombuffer(zlib.decompress(blob), dtype="<f2").astype(np.float64)


def _coda_index(p: Params, auto: bool) -> NDArray[np.int64]:
    t = lags(p)
    lo, hi = p.coda_s
    m = (np.abs(t) >= lo) & (np.abs(t) <= hi)
    if auto:
        m &= t > 0
    return np.nonzero(m)[0]


def stretching(ref: Array, cur: Array, p: Params, auto: bool = False, steps: int = 201) -> tuple[float, float]:
    """dv/v (a fraction) and the correlation coefficient that measured it."""
    out = stretch_many(ref, cur[None, :], p, auto, steps)
    return float(out[0][0]), float(out[1][0])


def stretch_many(
    ref: Array, days: NDArray[np.float64], p: Params, auto: bool = False, steps: int = 201
) -> tuple[Array, Array]:
    """dv/v and coherence for each row of days against one reference."""
    t = lags(p)
    idx = _coda_index(p, auto)
    tc = t[idx]
    eps = np.linspace(-p.max_stretch, p.max_stretch, steps)
    stretched = np.stack([np.interp(tc * (1 + e), t, ref) for e in eps])
    stretched -= stretched.mean(axis=1, keepdims=True)
    stretched /= np.linalg.norm(stretched, axis=1, keepdims=True) + 1e-20
    cur = days[:, idx]
    cur = cur - cur.mean(axis=1, keepdims=True)
    cur /= np.linalg.norm(cur, axis=1, keepdims=True) + 1e-20
    cc = cur @ stretched.T  # days × trials
    best = np.argmax(cc, axis=1)
    dvv = eps[best].astype(np.float64)
    coh = cc[np.arange(len(best)), best].astype(np.float64)
    de = eps[1] - eps[0]
    for i, j in enumerate(best):
        if 0 < j < steps - 1:
            y0, y1, y2 = cc[i, j - 1], cc[i, j], cc[i, j + 1]
            den = y0 - 2 * y1 + y2
            if den < 0:
                off = 0.5 * (y0 - y2) / den
                dvv[i] = eps[j] + off * de
                coh[i] = y1 - 0.25 * (y0 - y2) * off
    return dvv, np.minimum(coh, 1.0)


def weaver_error(cc: float, p: Params) -> float:
    """The standard error of dv/v from the coherence, the band and the coda window (Weaver et al. 2011)."""
    cc = min(max(cc, 1e-3), 0.999)
    t1, t2 = p.coda_s
    fc = (p.band_hz[0] + p.band_hz[1]) / 2
    wc = 2 * math.pi * fc
    big_t = 1 / (p.band_hz[1] - p.band_hz[0])
    return math.sqrt(1 - cc**2) / (2 * cc) * math.sqrt(6 * math.sqrt(math.pi / 2) * big_t / (wc**2 * (t2**3 - t1**3)))


def moving_stack(days: NDArray[np.float64], n: int) -> NDArray[np.float64]:
    """Each row replaced by the mean of it and the n − 1 rows before it."""
    if n <= 1:
        return days
    c = np.cumsum(np.vstack([np.zeros((1, days.shape[1])), days]), axis=0)
    i = np.arange(1, len(days) + 1)
    j = np.maximum(i - n, 0)
    return np.asarray((c[i] - c[j]) / (i - j)[:, None], dtype=np.float64)
