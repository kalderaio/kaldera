"""The measures of one event: per station on its classification streams, combined by median."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np
from kaldera import Client, Event, NoDataError, parse_sid, steady
from obspy import Trace, UTCDateTime
from scipy.signal import hilbert, welch
from scipy.stats import kurtosis

from .settings import Settings

FEATURES = [
    "duration_s",
    "peak_hz",
    "centroid_hz",
    "fi",
    "rise_s",
    "kurtosis",
    "decay_s",
    "snr",
    "sp_s",
    "has_s",
    "n_stations",
    "infrasound_snr",
]
PAD = 10.0  # seconds read beyond the window, so the filter settles outside it


def envelope(tr: Trace, smooth_s: float) -> np.ndarray:
    """The smoothed amplitude envelope (Hilbert transform, moving mean over smooth_s)."""
    env = np.abs(hilbert(np.asarray(tr.data, dtype=np.float64)))
    n = max(1, round(smooth_s * tr.stats.sampling_rate))
    return np.convolve(env, np.ones(n) / n, mode="same")


def band_mean(f: np.ndarray, amp: np.ndarray, band: tuple[float, float]) -> float:
    """Mean spectral amplitude in [band); NaN if the band holds no frequency."""
    sel = (f >= band[0]) & (f < band[1])
    return float(amp[sel].mean()) if sel.any() else math.nan


@dataclass
class Analysis:
    """One trace's measures, with what they were made from: the band-passed trace, its envelope, the noise level
    before the event, the envelope's peak, and the onset and end (sample indices; None without an onset)."""

    measures: dict[str, float]
    tr: Trace
    env: np.ndarray
    noise: float
    peak: int
    on: int | None = None
    off: int | None = None


def station(tr: Trace, t0: UTCDateTime, s: Settings) -> dict[str, float] | None:
    """The measures on one trace, the event at t0; None without enough data around it."""
    a = analyse(tr, t0, s)
    return a.measures if a is not None else None


def analyse(tr: Trace, t0: UTCDateTime, s: Settings) -> Analysis | None:
    """The measures on one trace and what they were made from; None without enough data around the event."""
    fs = tr.stats.sampling_rate
    tr = tr.copy()
    tr.detrend("demean")
    tr.taper(max_percentage=0.02, type="cosine")
    tr.filter("bandpass", freqmin=s.highpass_hz, freqmax=min(s.lowpass_hz, 0.45 * fs), corners=4, zerophase=True)
    env = envelope(tr, s.smooth_s)
    i0 = round((t0 - tr.stats.starttime) * fs)
    pre = round(s.pre_s * fs)
    if i0 - pre < 0 or i0 >= len(env):
        return None
    noise = float(np.median(env[i0 - pre : i0 - round(fs)]))
    if not noise > 0:
        return None
    end = len(env) - round(PAD * fs)
    seg = env[i0 - round(2 * fs) : end]  # an onset may lead the event time slightly
    base = i0 - round(2 * fs)
    above = np.flatnonzero(seg > s.envelope_k * noise)
    ip = base + int(np.argmax(seg))
    peak = float(env[ip])
    out: dict[str, float] = {"snr": peak / noise}
    if above.size == 0:
        return Analysis(out, tr, env, noise, ip)
    on, off = base + int(above[0]), base + int(above[-1])
    out["duration_s"] = (off - on) / fs
    out["rise_s"] = max(0.0, (ip - on) / fs)
    below = np.flatnonzero(env[ip:end] < peak / math.e)
    out["decay_s"] = (below[0] if below.size else end - ip) / fs
    onset = np.asarray(tr.data[max(0, on - round(2 * fs)) : on + round(3 * fs)], dtype=np.float64)
    out["kurtosis"] = float(kurtosis(onset, fisher=False))
    f, p = spectrum(tr, on, off)
    amp = np.sqrt(p)
    sel = f >= s.highpass_hz
    f, amp = f[sel], amp[sel]
    if amp.size and amp.sum() > 0:
        out["peak_hz"] = float(f[int(np.argmax(amp))])
        out["centroid_hz"] = float((f * amp).sum()) / float(amp.sum())
        hi, lo = band_mean(f, amp, s.fi_high_hz), band_mean(f, amp, s.fi_low_hz)
        if hi > 0 and lo > 0:
            out["fi"] = math.log10(hi / lo)
    return Analysis(out, tr, env, noise, ip, on, off)


def spectrum(tr: Trace, on: int, off: int) -> tuple[np.ndarray, np.ndarray]:
    """Welch power between onset and end (at least a second)."""
    fs = tr.stats.sampling_rate
    data = np.asarray(tr.data[on : max(off, on + round(fs)) + 1], dtype=np.float64)
    f, p = welch(data, fs=fs, nperseg=min(len(data), round(4 * fs)))
    return f, p


def streams_for(ev: Event, s: Settings) -> list[str]:
    """The configured classification streams, else the event's picked vertical channels."""
    if s.streams:
        return s.streams
    return sorted({p["sid"] for p in ev.get("picks") or [] if p["sid"].endswith("_Z")})


def window(ev: Event, s: Settings) -> tuple[UTCDateTime, UTCDateTime, UTCDateTime]:
    """The event time, and the start and end of the data read for it."""
    t0 = UTCDateTime(ev["time"])
    dur = float(ev.get("duration_s") or 0) or s.default_duration_s
    return t0, t0 - s.pre_s - PAD, t0 + min(dur + s.post_s, s.max_window_s) + PAD


def read(client: Client, sid: str, t1: UTCDateTime, t2: UTCDateTime) -> Trace | None:
    """One stream's data in [t1, t2], gaps joined by a straight line; None without data."""
    net, sta, loc, cha = parse_sid(sid)
    try:
        st = client.get_waveforms(net, sta, loc, cha, t1, t2)
    except NoDataError:
        return None
    steady(st).merge(fill_value="interpolate")  # zeros would make a step as large as the digitizer's offset
    return st[0] if st else None


def s_minus_p(ev: Event) -> float | None:
    """The median S-P time over streams with both picks."""
    picks: dict[str, dict[str, float]] = {}
    for p in ev.get("picks") or []:
        picks.setdefault(p["sid"].rsplit("_", 1)[0], {})[p["phase"]] = UTCDateTime(p["time"]).timestamp
    sp = [d["S"] - d["P"] for d in picks.values() if "P" in d and "S" in d and d["S"] > d["P"]]
    return float(np.median(sp)) if sp else None


def combine(per_station: list[dict[str, float]], ev: Event) -> dict[str, float]:
    """The event's measures: the median over stations of each, plus the pick-based and network measures."""
    out: dict[str, float] = {}
    for name in FEATURES:
        vals = [d[name] for d in per_station if name in d and math.isfinite(d[name])]
        if vals:
            out[name] = round(float(np.median(vals)), 4)
    out["has_s"] = 1.0 if any(p["phase"] == "S" for p in ev.get("picks") or []) else 0.0
    sp = s_minus_p(ev)
    if sp is not None:
        out["sp_s"] = round(sp, 3)
    out["n_stations"] = float(len(per_station))
    return out


def measure(client: Client, ev: Event, s: Settings) -> dict[str, float]:
    """The event's measures from its waveforms; empty when no stream has data."""
    t0, t1, t2 = window(ev, s)
    per: list[dict[str, float]] = []
    for sid in streams_for(ev, s):
        tr = read(client, sid, t1, t2)
        m = station(tr, t0, s) if tr is not None else None
        if m is not None:
            per.append(m)
    if not per:
        return {}
    out = combine(per, ev)
    infra: list[float] = []
    for sid in s.infrasound_streams:
        tr = read(client, sid, t1, t2)
        m = station(tr, t0, s) if tr is not None else None
        if m is not None:
            infra.append(m["snr"])
    if infra:
        out["infrasound_snr"] = round(float(np.median(infra)), 4)
    return out


def vector(features: dict[str, Any], names: list[str]) -> list[float]:
    """The measures in a fixed order for a model, NaN where one is missing."""
    return [float(features[n]) if n in features else math.nan for n in names]
