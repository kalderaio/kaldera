"""Array processing in the manner of PMCC: in sliding windows, the time delays between every pair of elements from
cross-correlation, then the slowness vector that best explains them (least squares). The slowness gives the
back-azimuth (where the wave comes from, degrees clockwise from north) and the apparent velocity across the array;
the mean pair correlation and the delay residual tell how coherent the arrival is."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy import signal

Array = np.ndarray[Any, np.dtype[np.float64]]
EARTH_M = 6_371_000.0


@dataclass(frozen=True)
class Element:
    """One sensor of an array."""

    sid: str  # NET.STA.LOC.CHA
    lon: float
    lat: float
    elevation_m: float = 0.0


@dataclass(frozen=True)
class Geometry:
    """Element positions east and north of the array's centre, in metres."""

    lon: float
    lat: float
    x: Array
    y: Array

    @property
    def aperture_m(self) -> float:
        """The largest distance between two elements."""
        d = np.hypot(self.x[:, None] - self.x[None, :], self.y[:, None] - self.y[None, :])
        return float(d.max()) if d.size else 0.0


def geometry(elements: list[Element]) -> Geometry:
    """The local plane around the elements' centre (an array spans at most a few kilometres)."""
    lon0 = float(np.mean([e.lon for e in elements]))
    lat0 = float(np.mean([e.lat for e in elements]))
    k = math.cos(math.radians(lat0))
    x = np.array([math.radians(e.lon - lon0) * EARTH_M * k for e in elements])
    y = np.array([math.radians(e.lat - lat0) * EARTH_M for e in elements])
    return Geometry(lon0, lat0, x, y)


def azimuth_deg(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """The initial bearing from point 1 to point 2, degrees clockwise from north."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def distance_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return EARTH_M / 1000 * 2 * math.asin(math.sqrt(min(1.0, a)))


def angle_diff(a: float, b: float) -> float:
    """The smallest signed difference a - b in degrees, in (-180, 180]."""
    d = (a - b + 180.0) % 360.0 - 180.0
    return 180.0 if d == -180.0 else d


def bandpass(x: Array, rate: float, band: tuple[float, float]) -> Array:
    """Zero-phase Butterworth band-pass (order 4); the band is clipped below Nyquist."""
    hi = min(band[1], 0.45 * rate)
    if not 0 < band[0] < hi:
        return np.asarray(x - np.mean(x), dtype=np.float64)
    sos = signal.butter(4, [band[0], hi], btype="band", fs=rate, output="sos")
    out: Array = signal.sosfiltfilt(sos, x - np.mean(x))
    return out


@dataclass(frozen=True)
class Estimate:
    """One window's arrival."""

    baz_deg: float
    velocity_m_s: float
    correlation: float
    residual_s: float  # RMS misfit of the pair delays
    sx: float
    sy: float  # slowness, s/m, along the direction of travel
    pairs: int


def pair_delay(a: Array, b: Array, max_lag: int) -> tuple[float, float]:
    """(delay of b after a in samples, sub-sample by a parabola through the peak; normalised correlation there)."""
    n = len(a)
    den = math.sqrt(float(np.dot(a, a)) * float(np.dot(b, b)))
    if den <= 0:
        return 0.0, 0.0
    c = signal.correlate(b, a, mode="full", method="fft")
    lags = signal.correlation_lags(len(b), n, mode="full")
    keep = np.abs(lags) <= max_lag
    c, lags = c[keep], lags[keep]
    i = int(np.argmax(c))
    shift = 0.0
    if 0 < i < len(c) - 1:
        y0, y1, y2 = c[i - 1], c[i], c[i + 1]
        d = y0 - 2 * y1 + y2
        if d < 0:
            shift = 0.5 * (y0 - y2) / d
    return float(lags[i]) + shift, float(c[i]) / den


def estimate(
    traces: Array, rate: float, geo: Geometry, max_delay_s: float, min_pair_cc: float = 0.2
) -> Estimate | None:
    """The slowness that explains the pair delays of one window (rows of traces are the elements, filtered)."""
    n = traces.shape[0]
    max_lag = max(1, math.ceil(max_delay_s * rate))
    rows, delays, weights, ccs = [], [], [], []
    for i in range(n):
        for j in range(i + 1, n):
            lag, cc = pair_delay(traces[i], traces[j], max_lag)
            ccs.append(cc)
            if cc < min_pair_cc:
                continue
            rows.append((geo.x[j] - geo.x[i], geo.y[j] - geo.y[i]))
            delays.append(lag / rate)
            weights.append(cc)
    if len(rows) < 3:
        return None
    a = np.array(rows)
    if np.linalg.matrix_rank(a) < 2:
        return None
    w = np.sqrt(np.array(weights))
    d = np.array(delays)
    s, *_ = np.linalg.lstsq(a * w[:, None], d * w, rcond=None)
    sx, sy = float(s[0]), float(s[1])
    mag = math.hypot(sx, sy)
    if mag <= 0:
        return None
    travel = math.degrees(math.atan2(sx, sy)) % 360.0
    resid = float(np.sqrt(np.mean((a @ s - d) ** 2)))
    return Estimate((travel + 180.0) % 360.0, 1.0 / mag, float(np.mean(ccs)), resid, sx, sy, len(rows))


def beam(traces: Array, rate: float, geo: Geometry, sx: float, sy: float) -> Array:
    """Delay-and-sum: each element shifted back by its predicted delay, then averaged."""
    n = traces.shape[1]
    f = np.fft.rfftfreq(n, 1.0 / rate)
    out = np.zeros(n)
    for k in range(traces.shape[0]):
        tau = geo.x[k] * sx + geo.y[k] * sy
        out += np.fft.irfft(np.fft.rfft(traces[k]) * np.exp(2j * np.pi * f * tau), n)
    res: Array = out / traces.shape[0]
    return res


@dataclass(frozen=True)
class WindowResult:
    """One sliding window: its start (seconds into the block) and what was found."""

    offset_s: float
    length_s: float
    est: Estimate | None
    rms: float  # beam RMS in the window, in the traces' units (Pa when calibrated)
    peak: float  # beam peak absolute value


def sliding(
    traces: Array,
    rate: float,
    geo: Geometry,
    window_s: float,
    step_s: float,
    band: tuple[float, float],
    max_velocity_m_s: float = 1000.0,
    min_velocity_m_s: float = 250.0,
) -> tuple[list[WindowResult], Array]:
    """Every window of the block, and the filtered traces. The pair delays searched are those of the slowest
    velocity allowed across the aperture, with a margin."""
    filt = np.vstack([bandpass(tr, rate, band) for tr in traces])
    n = filt.shape[1]
    win, step = round(window_s * rate), max(1, round(step_s * rate))
    max_delay = geo.aperture_m / max(1.0, min_velocity_m_s) * 1.2 + 2.0 / rate
    taper = signal.windows.tukey(win, 0.1) if win > 2 else np.ones(max(win, 1))
    out = []
    for start in range(0, n - win + 1, step):
        seg = filt[:, start : start + win] * taper
        est = estimate(seg, rate, geo, max_delay)
        if est is not None and est.velocity_m_s > max_velocity_m_s * 4:
            est = None
        b = beam(seg, rate, geo, est.sx, est.sy) if est else seg.mean(axis=0)
        out.append(WindowResult(start / rate, win / rate, est, float(np.sqrt(np.mean(b**2))), float(np.abs(b).max())))
    return out, filt


def plane_wave(
    geo: Geometry,
    rate: float,
    seconds: float,
    baz_deg: float,
    velocity_m_s: float,
    pulse: Array | None = None,
    at_s: float | None = None,
    noise: float = 0.0,
    seed: int = 0,
) -> Array:
    """Synthetic traces of a plane wave arriving from baz at the given apparent velocity (tests, simulation)."""
    n = round(seconds * rate)
    t = np.arange(n) / rate
    travel = math.radians((baz_deg + 180.0) % 360.0)
    sx, sy = math.sin(travel) / velocity_m_s, math.cos(travel) / velocity_m_s
    rng = np.random.default_rng(seed)
    at = seconds / 2 if at_s is None else at_s
    out = np.zeros((len(geo.x), n))
    for k in range(len(geo.x)):
        tau = geo.x[k] * sx + geo.y[k] * sy
        if pulse is None:
            out[k] = ricker(t - at - tau, 2.0)
        else:
            out[k] = np.interp(t - tau, t, pulse, left=0.0, right=0.0)
        if noise:
            out[k] += rng.normal(0.0, noise, n)
    return out


def ricker(t: Array, f: float) -> Array:
    """A Ricker wavelet of peak frequency f centred at t = 0."""
    a = (np.pi * f * t) ** 2
    out: Array = (1 - 2 * a) * np.exp(-a)
    return out
