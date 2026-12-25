"""Measuring a selected window: the classifier's measures, band energies and envelopes, and its suggestion.

The window is treated as an event at start lasting end - start, so the measures are exactly those classifying
gives. Nothing is written.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import numpy as np
from kaldera import Client, PlatformError, parse_sid
from obspy import Trace, UTCDateTime

from . import model as models
from .classify import suggest
from .features import Analysis, analyse, combine, read, spectrum, window
from .settings import Settings

BUCKETS = 200
MAX_CHANNELS = 12
KEYS = {"volcano", "start", "end", "channels"}
SUGGESTION = ("suggested_type", "confidence", "probabilities", "signal_class", "method")
_RFC3339 = re.compile(r"^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$")


class Invalid(Exception):
    """A request that cannot be measured: the HTTP status and why."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass(frozen=True)
class Selection:
    """What to measure."""

    volcano: str
    start: UTCDateTime
    end: UTCDateTime
    channels: list[str] | None


def when(v: Any, name: str) -> UTCDateTime:  # noqa: ANN401
    """An RFC 3339 time with its zone."""
    if not isinstance(v, str) or not _RFC3339.match(v):
        raise Invalid(400, f"{name} is not an RFC 3339 time")
    try:
        return UTCDateTime(v)
    except (TypeError, ValueError) as e:
        raise Invalid(400, f"{name} is not an RFC 3339 time") from e


def parse(body: Any) -> Selection:  # noqa: ANN401
    """The selection in a request body; Invalid (400) otherwise."""
    if not isinstance(body, dict):
        raise Invalid(400, "the body is a JSON object")
    unknown = set(body) - KEYS
    if unknown:
        raise Invalid(400, f"unknown fields {sorted(unknown)}")
    volcano = body.get("volcano")
    if not isinstance(volcano, str) or not volcano:
        raise Invalid(400, "volcano is required")
    for k in ("start", "end"):
        if k not in body:
            raise Invalid(400, f"{k} is required")
    start, end = when(body["start"], "start"), when(body["end"], "end")
    if end <= start:
        raise Invalid(400, "end is not after start")
    channels = body.get("channels")
    if channels is not None:
        if not isinstance(channels, list) or not channels:
            raise Invalid(400, "channels is a non-empty list of FDSN source identifiers")
        if len(channels) > MAX_CHANNELS:
            raise Invalid(400, f"at most {MAX_CHANNELS} channels")
        for c in channels:
            if not isinstance(c, str) or not c.startswith("FDSN:"):
                raise Invalid(400, "channels are FDSN source identifiers (FDSN:...)")
            try:
                parse_sid(c)
            except ValueError as e:
                raise Invalid(400, f"invalid channel {c}") from e
        channels = list(dict.fromkeys(channels))
    return Selection(volcano, start, end, channels)


def iso(t: UTCDateTime) -> str:
    """RFC 3339 UTC, milliseconds when there are any."""
    d: datetime = t.datetime
    return d.isoformat(timespec="milliseconds" if d.microsecond else "seconds") + "Z"


def num(x: float, digits: int) -> float | None:
    """Rounded; None when not finite."""
    return round(float(x), digits) if math.isfinite(x) else None


def finite(m: dict[str, float]) -> dict[str, float]:
    """Measures rounded as combine does, those that could not be made left out."""
    return {k: round(float(v), 4) for k, v in m.items() if math.isfinite(v)}


def fetch(client: Client, sid: str, t1: UTCDateTime, t2: UTCDateTime) -> Trace | None:
    """One stream's data; None without data or when the caller may not read it."""
    try:
        return read(client, sid, t1, t2)
    except PlatformError as e:
        if e.status in (401, 403, 404):
            return None
        raise Invalid(503, "waveforms unavailable") from e
    except OSError as e:
        raise Invalid(503, "waveforms unavailable") from e


def shares(a: Analysis, s: Settings) -> list[dict[str, float]]:
    """The share of Welch power from onset to end in each band, of the power in the band-passed range."""
    if a.on is None or a.off is None:
        return []
    fs = a.tr.stats.sampling_rate
    f, p = spectrum(a.tr, a.on, a.off)
    inside = (f >= s.highpass_hz) & (f <= min(s.lowpass_hz, 0.45 * fs))
    total = float(p[inside].sum())
    if not total > 0:
        return []
    out = []
    for lo, hi in s.bands_hz:
        if lo >= fs / 2:
            continue
        e = float(p[inside & (f >= lo) & (f < hi)].sum())
        out.append({"low_hz": lo, "high_hz": hi, "share": round(e / total, 4)})
    return out


def median_shares(per: list[list[dict[str, float]]], s: Settings) -> list[dict[str, float]]:
    """Each band's median share over the stations that have it."""
    out = []
    for lo, hi in s.bands_hz:
        vals = [b["share"] for bands in per for b in bands if (b["low_hz"], b["high_hz"]) == (lo, hi)]
        if vals:
            out.append({"low_hz": lo, "high_hz": hi, "share": round(float(np.median(vals)), 4)})
    return out


def envelope(a: Analysis, t1: UTCDateTime, t2: UTCDateTime) -> dict[str, Any]:
    """The envelope over the noise level, as each bucket's maximum over the read window."""
    fs = a.tr.stats.sampling_rate
    shift = round((a.tr.stats.starttime - t1) * fs)
    edges = np.floor(np.linspace(0, (t2 - t1) * fs, BUCKETS + 1)).astype(int) - shift
    rel = a.env / a.noise
    out: list[float | None] = []
    for i in range(BUCKETS):
        lo, hi = max(int(edges[i]), 0), min(int(edges[i + 1]), len(rel))
        out.append(num(float(np.max(rel[lo:hi])), 3) if hi > lo else None)
    return {"bucket_s": round((t2 - t1) / BUCKETS, 4), "max": out, "peak_s": round((shift + a.peak) / fs, 3)}


def measure(
    sel: Selection,
    settings_for: Callable[[str], Settings | None],
    client: Client,
    loaded: models.Models,
) -> dict[str, Any]:
    """The window's measures per station and combined, band energies, envelopes and the suggestion."""
    s = settings_for(sel.volcano)
    if s is None:
        raise Invalid(404, f"unknown volcano {sel.volcano}")
    duration = sel.end - sel.start
    if duration > s.max_window_s:
        raise Invalid(400, f"the window is longer than the volcano's {s.max_window_s:g} s")
    channels = sel.channels or s.streams
    if not channels:
        raise Invalid(400, "the volcano has no classification streams: give channels")
    ev = {"time": str(sel.start), "duration_s": duration, "picks": []}
    t0, t1, t2 = window(ev, s)
    per: list[dict[str, float]] = []
    bands: list[list[dict[str, float]]] = []
    stations: list[dict[str, Any]] = []
    missing: list[str] = []
    for sid in channels:
        tr = fetch(client, sid, t1, t2)
        a = analyse(tr, t0, s) if tr is not None else None
        if a is None:
            missing.append(sid)
            continue
        b = shares(a, s)
        per.append(a.measures)
        bands.append(b)
        stations.append({"sid": sid, "features": finite(a.measures), "bands": b, "envelope": envelope(a, t1, t2)})
    if not per:
        raise Invalid(422, "no channel has data in the window")
    features = combine(per, ev)
    infra = []
    for sid in s.infrasound_streams:
        tr = fetch(client, sid, t1, t2)
        a = analyse(tr, t0, s) if tr is not None else None
        if a is not None:
            infra.append(a.measures["snr"])
    if infra:
        features["infrasound_snr"] = round(float(np.median(infra)), 4)
    features = finite(features)
    sug = suggest(features, s, loaded)
    return {
        "volcano": sel.volcano,
        "start": iso(sel.start),
        "end": iso(sel.end),
        "channels": [st["sid"] for st in stations],
        "missing": missing,
        "features": features,
        "bands": median_shares(bands, s),
        "stations": stations,
        "suggestion": {k: sug[k] for k in SUGGESTION} if sug is not None else None,
    }
