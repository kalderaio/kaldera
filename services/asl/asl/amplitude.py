"""Amplitudes from response-corrected ground motion, and reduced displacement.

Each station's channel is corrected for its instrument response (velocity, m/s) and band-passed; displacement is
the band-passed integral. A window's amplitude is the RMS of its samples, kept only when at least COVERAGE of the
window has data.

Reduced displacement in its RMS form, in cm² (Aki and Koyanagi's peak-to-peak / (2 sqrt 2) for a sinusoid):
  body waves     DR_b = A_rms r
  surface waves  DR_s = A_rms sqrt(r lambda), lambda = beta / f
with A_rms the displacement (cm), r the source-station distance (cm), beta the wave speed and f the band's centre.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.signal import butter, sosfiltfilt

from .geo import Array

COVERAGE = 0.9


@dataclass
class Motion:
    """One station's band-passed ground motion over a span: velocity (m/s) and displacement (m)."""

    station: str
    start: float  # Unix seconds of the first sample
    rate: float
    velocity: Array
    displacement: Array


def bandpass(x: Array, rate: float, band: tuple[float, float], order: int = 4) -> Array:
    """Zero-phase Butterworth band-pass (the high corner kept below 0.45 of the sampling rate)."""
    hi = min(band[1], 0.45 * rate)
    sos = butter(order, [band[0], hi], btype="bandpass", fs=rate, output="sos")
    return np.asarray(sosfiltfilt(sos, x), dtype=np.float64)


def motion_from_velocity(station: str, start: float, rate: float, vel: Array, band: tuple[float, float]) -> Motion:
    """Band-passed velocity and displacement from a response-corrected velocity record."""
    v = bandpass(np.asarray(vel, dtype=np.float64) - float(np.mean(vel)), rate, band)
    d = np.cumsum(v) / rate
    d = bandpass(d - float(np.mean(d)), rate, band)
    return Motion(station, start, rate, v, d)


def window_rms(x: Array, start: float, rate: float, starts: Array, window_s: float) -> Array:
    """RMS of x over [s, s + window_s) for each s in starts; NaN where under COVERAGE of the window has data."""
    out = np.full(len(starts), np.nan)
    want = window_s * rate
    for k, s in enumerate(starts):
        i0 = math.ceil((s - start) * rate - 1e-6)
        i1 = math.ceil((s + window_s - start) * rate - 1e-6)
        lo, hi = max(i0, 0), min(i1, len(x))
        if hi - lo < COVERAGE * want:
            continue
        seg = x[lo:hi]
        seg = seg[np.isfinite(seg)]
        if seg.size >= COVERAGE * want:
            out[k] = float(np.sqrt(np.mean(seg * seg)))
    return out


def dr_body(a_rms_m: float, r_m: float) -> float:
    """Body-wave reduced displacement in cm²."""
    return (a_rms_m * 100.0) * (r_m * 100.0)


def dr_surface(a_rms_m: float, r_m: float, speed_m_s: float, freq_hz: float) -> float:
    """Surface-wave reduced displacement in cm²."""
    wavelength_cm = speed_m_s / freq_hz * 100.0
    return (a_rms_m * 100.0) * math.sqrt(r_m * 100.0 * wavelength_cm)
