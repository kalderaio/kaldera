"""Cross-correlation with NumPy and SciPy FFTs: event windows against each other, and templates over continuous data.

Event pairs: each window is detrended, tapered and band-passed (zero-phase Butterworth, order 4), and the pair's
correlation coefficient is the peak of the normalised cross-correlation within ±max_lag. A network value is the mean
over the stations both events have.

Templates: the normalised cross-correlation of a template with every window of the same length in a continuous
trace (the template's samples against the window's, both demeaned), computed with overlap-add FFT convolution and
running sums. Stations are stacked after shifting each by its moveout in the template, and detections are the peaks
of the stack above median + k·MAD of the stack.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from scipy import signal

Array = NDArray[np.float64]


def bandpass(x: Array, fs: float, band: tuple[float, float], order: int = 4) -> Array:
    """Zero-phase band-pass; the upper edge is held below Nyquist."""
    lo, hi = band
    hi = min(hi, 0.45 * fs)
    sos = signal.butter(order, [lo, hi], btype="bandpass", fs=fs, output="sos")
    out: Array = signal.sosfiltfilt(sos, x)
    return out


def prepare(x: Array, fs: float, band: tuple[float, float], taper: float = 0.05) -> Array:
    """A window ready to correlate: linear trend removed, cosine-tapered at both ends, band-passed."""
    y = signal.detrend(np.asarray(x, dtype=np.float64), type="linear")
    n = len(y)
    if n < 8:
        return np.zeros(n)
    y = y * signal.windows.tukey(n, alpha=2 * taper)
    return bandpass(y, fs, band)


def pair_cc(a: Array, b: Array, max_lag: int) -> tuple[float, int]:
    """Peak normalised cross-correlation of two windows within ±max_lag samples, and the lag (b later is positive)."""
    cc, lag = many_cc(a, b[None, :], max_lag)
    return float(cc[0]), int(lag[0])


def many_cc(a: Array, others: Array, max_lag: int) -> tuple[Array, NDArray[np.int64]]:
    """pair_cc of a against each row of others (all the same length as a), in one batch of FFTs."""
    n = a.shape[0]
    m = others.shape[0]
    if m == 0:
        return np.zeros(0), np.zeros(0, dtype=np.int64)
    nfft = 1 << int(np.ceil(np.log2(2 * n)))
    fa = np.fft.rfft(a, nfft)
    fb = np.fft.rfft(others, nfft, axis=1)
    full = np.fft.irfft(fb * np.conj(fa)[None, :], nfft, axis=1)
    lag = min(max_lag, n - 1)
    lags = np.concatenate([full[:, nfft - lag :], full[:, : lag + 1]], axis=1)
    norm = np.sqrt(np.sum(a * a) * np.sum(others * others, axis=1))
    norm[norm == 0] = np.inf
    cc = lags / norm[:, None]
    best = np.argmax(cc, axis=1)
    return cc[np.arange(m), best], (best - lag).astype(np.int64)


def matrix(windows: list[dict[str, Array]], max_lag: int, min_stations: int) -> tuple[Array, Array]:
    """Network CC (mean over shared stations) between every pair of events; NaN with fewer shared stations than
    min_stations. Also the number of shared stations."""
    n = len(windows)
    total = np.zeros((n, n))
    count = np.zeros((n, n))
    stations = sorted({s for w in windows for s in w})
    for s in stations:
        idx = [i for i, w in enumerate(windows) if s in w]
        if len(idx) < 2:
            continue
        rows = np.stack([windows[i][s] for i in idx])
        for k, i in enumerate(idx):
            cc, _ = many_cc(rows[k], rows, max_lag)
            total[i, idx] += cc
            count[i, idx] += 1
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.where(count >= min_stations, total / np.maximum(count, 1), np.nan)
    np.fill_diagonal(out, 1.0)
    return out, count


def sliding_ncc(template: Array, data: Array) -> Array:
    """Normalised cross-correlation of the template with every window of data of its length (len(data) - n + 1
    values). Windows without energy (gaps filled with zeros, dead channels) give 0."""
    n = len(template)
    if len(data) < n:
        return np.zeros(0)
    t = template - template.mean()
    tn = float(np.sqrt(np.sum(t * t)))
    if tn == 0:
        return np.zeros(len(data) - n + 1)
    x = np.asarray(data, dtype=np.float64)
    x = x - x.mean()
    num = signal.oaconvolve(x, t[::-1], mode="valid")
    c1 = np.concatenate([[0.0], np.cumsum(x)])
    c2 = np.concatenate([[0.0], np.cumsum(x * x)])
    s1 = c1[n:] - c1[:-n]
    s2 = c2[n:] - c2[:-n]
    var = s2 - s1 * s1 / n
    floor = 1e-10 * max(float(np.median(var)), 1e-30)
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.where(var > floor, num / (tn * np.sqrt(np.maximum(var, floor))), 0.0)
    return np.clip(out, -1.0, 1.0)


@dataclass(frozen=True)
class Peak:
    """A detection in a stacked correlation function."""

    index: int  # sample of the stack (the template's reference time)
    cc: float  # stacked value
    stations: int  # stations contributing there
    station_cc: dict[str, float]


def stack(ccs: dict[str, Array], offsets: dict[str, int], length: int) -> tuple[Array, Array, dict[str, Array]]:
    """Each station's correlation shifted by its moveout (offset samples after the reference) onto one axis of
    length samples: the mean over stations that cover each sample, how many do, and the shifted traces (NaN where a
    station has none)."""
    total = np.zeros(length)
    count = np.zeros(length)
    shifted: dict[str, Array] = {}
    for s, cc in ccs.items():
        off = offsets[s]
        lane = np.full(length, np.nan)
        lo = max(0, -off)
        hi = min(length, len(cc) - off)
        if hi > lo:
            lane[lo:hi] = cc[lo + off : hi + off]
        ok = np.isfinite(lane)
        total[ok] += lane[ok]
        count[ok] += 1
        shifted[s] = lane
    with np.errstate(invalid="ignore", divide="ignore"):
        mean = np.where(count > 0, total / np.maximum(count, 1), 0.0)
    return mean, count, shifted


def mad_threshold(x: Array, k: float) -> tuple[float, float, float]:
    """median + k·MAD of x (MAD: the median absolute deviation), with the median and the MAD."""
    finite = x[np.isfinite(x)]
    if finite.size == 0:
        return float("inf"), 0.0, 0.0
    med = float(np.median(finite))
    mad = float(np.median(np.abs(finite - med)))
    return med + k * mad, med, mad


def peaks(
    stacked: Array,
    count: Array,
    shifted: dict[str, Array],
    threshold: float,
    min_stations: int,
    separation: int,
) -> list[Peak]:
    """Local maxima above threshold where at least min_stations contribute, at least separation samples apart (the
    larger kept)."""
    ok = (stacked >= threshold) & (count >= min_stations)
    cand = np.flatnonzero(ok)
    if cand.size == 0:
        return []
    order = cand[np.argsort(-stacked[cand], kind="stable")]
    taken: list[int] = []
    blocked = np.zeros(len(stacked), dtype=bool)
    for i in order:
        if blocked[i]:
            continue
        taken.append(int(i))
        blocked[max(0, i - separation + 1) : i + separation] = True
    out = []
    for i in sorted(taken):
        sc = {s: round(float(v[i]), 4) for s, v in shifted.items() if np.isfinite(v[i])}
        out.append(Peak(i, float(stacked[i]), int(count[i]), sc))
    return out
