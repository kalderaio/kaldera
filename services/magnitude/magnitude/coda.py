"""Coda duration: from the onset until the smoothed envelope falls back to a multiple of the noise before it."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
from obspy import Trace, UTCDateTime


@dataclass
class MdSettings:
    """A volcano's duration magnitude settings (its magnitude md object)."""

    a: float = -0.87  # Lee, Bennett and Meagher (1972), a general formula: uncalibrated for any volcano
    b: float = 2.0
    c: float = 0.0035
    k: float = 2.0  # the coda ends when the envelope falls below k times the noise RMS
    smooth_s: float = 1.0  # RMS window
    quiet_s: float = 5.0  # the envelope must stay below for this long, so a dip in the coda does not end it
    noise_s: float = 20.0  # seconds before the onset for the noise RMS (up to 2 s before it)
    max_s: float = 300.0  # longest coda searched for; a station whose coda lasts longer is left out
    band: tuple[float, float] = (1.0, 20.0)
    calibrated: bool = False
    note: str = ""


def md_settings(magnitude: dict[str, Any]) -> MdSettings:
    """The settings over the defaults."""
    s = MdSettings()
    for k, v in (magnitude.get("md") or {}).items():
        if not hasattr(s, k):
            raise ValueError(f"unknown md setting {k}")
        setattr(s, k, (float(v[0]), float(v[1])) if k == "band" else v)
    return s


def rms_envelope(tr: Trace, smooth_s: float) -> np.ndarray:
    """The moving RMS over smooth_s, centred."""
    n = max(1, round(smooth_s * tr.stats.sampling_rate))
    sq = np.asarray(tr.data, dtype=np.float64) ** 2
    return np.asarray(np.sqrt(np.convolve(sq, np.ones(n) / n, mode="same")))


def coda_duration(
    tr: Trace, onset: UTCDateTime, s: MdSettings, end: UTCDateTime | None = None, start: UTCDateTime | None = None
) -> float | None:
    """Seconds from onset until the envelope, after its peak, falls below k times the noise RMS and stays there for
    quiet_s. The noise is measured before start (the event's start, default the onset), and the peak before end (the
    event's end), so neither the event's own beginning nor a later event is taken for noise or coda.

    None when the noise window or the signal is missing, the peak does not clear k times the noise, or the coda
    lasts beyond max_s.
    """
    tr = tr.copy()
    tr.detrend("demean")
    tr.taper(max_percentage=0.02, type="cosine")
    fs = tr.stats.sampling_rate
    tr.filter("bandpass", freqmin=s.band[0], freqmax=min(s.band[1], 0.45 * fs), corners=4, zerophase=True)
    env = rms_envelope(tr, s.smooth_s)
    i0 = round((onset - tr.stats.starttime) * fs)
    n0 = i0 if start is None else min(i0, round((start - tr.stats.starttime) * fs))
    pre, half = round(s.noise_s * fs), round(s.smooth_s * fs / 2)
    if n0 - pre < 0 or i0 >= len(env):
        return None
    noise = float(
        np.sqrt(np.mean(np.asarray(tr.data[n0 - pre : n0 - max(half, round(2 * fs))], dtype=np.float64) ** 2))
    )
    last = min(len(env) - half, i0 + round(s.max_s * fs))
    seg = env[i0:last]
    if not noise > 0 or seg.size == 0:
        return None
    stop = seg.size if end is None else max(1, min(seg.size, round((end - onset) * fs)))
    ip = int(np.argmax(seg[:stop]))
    if seg[ip] < s.k * noise:
        return None
    q = max(1, round(s.quiet_s * fs))
    below = (seg[ip:] < s.k * noise).astype(np.int64)
    quiet = np.flatnonzero(np.convolve(below, np.ones(q, dtype=np.int64), mode="valid") == q)
    if quiet.size == 0:
        return None
    return float((ip + quiet[0]) / fs)
