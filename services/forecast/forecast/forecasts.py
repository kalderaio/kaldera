"""A failure forecast from a series: binned, fitted by the chosen methods, hindcast, and laid out for the inverse-rate
plot (the inverse rate, each fit's line or curve, the forecast window)."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from .ffm import Fit, fit, hindcast
from .inputs import KINDS, Series, rfc

LABEL = "Decision support: a forecast from one precursor's trend, not a prediction to act on alone"


@dataclass(frozen=True)
class Options:
    """What the person chose."""

    start: datetime
    end: datetime
    bin_h: float
    methods: tuple[str, ...]
    p: float | None  # None: fitted (mle)
    fit_start: datetime | None
    observed_tf: datetime | None


def binned(s: Series, start: datetime, end: datetime, bin_h: float, counts: bool) -> tuple[np.ndarray, np.ndarray]:
    """Bin starts (hours from start) and the rate per hour (counts) or the mean (values); NaN where a value bin is
    empty."""
    n = max(1, math.ceil((end - start).total_seconds() / 3600 / bin_h))
    t = np.arange(n) * bin_h
    tot = np.zeros(n)
    num = np.zeros(n)
    for ti, v in zip(s.t, s.v, strict=False):
        h = (ti - start).total_seconds() / 3600
        i = int(h // bin_h)
        if 0 <= i < n and math.isfinite(v):
            tot[i] += v
            num[i] += 1
    if counts:
        return t, tot / bin_h
    with np.errstate(invalid="ignore", divide="ignore"):
        return t, np.where(num > 0, tot / np.maximum(num, 1), np.nan)


def _at(start: datetime, h: float | None) -> str | None:
    if h is None or not math.isfinite(h):
        return None
    return rfc(start + timedelta(hours=h))


def _clean(x: np.ndarray) -> list[float | None]:
    return [None if not math.isfinite(v) else round(float(v), 6) for v in x]


def run(kind: str, s: Series, o: Options) -> dict[str, Any]:
    """The whole result."""
    counts = bool(KINDS[kind]["counts"])
    t, rate = binned(s, o.start, o.end, o.bin_h, counts)
    from_h = 0.0 if o.fit_start is None else max(0.0, (o.fit_start - o.start).total_seconds() / 3600)
    m = t >= from_h - 1e-9
    obs_h = None if o.observed_tf is None else (o.observed_tf - o.start).total_seconds() / 3600
    with np.errstate(divide="ignore"):
        inv = np.where(rate > 0, 1.0 / rate, np.nan)
    fits: dict[str, Any] = {}
    curves: dict[str, Any] = {}
    skills: dict[str, Any] = {}
    warnings: list[str] = []
    end_h = float(t[-1]) + o.bin_h
    for method in o.methods:
        f: Fit = fit(method, t[m], rate[m], o.bin_h, counts, o.p)
        out = f.out()
        out |= {"tf": _at(o.start, f.tf_h), "lo": _at(o.start, f.lo_h), "hi": _at(o.start, f.hi_h)}
        if f.ok and f.tf_h is not None and f.tf_h < end_h:
            out["ok"], out["reason"] = False, "the forecast failure time is already past"
        fits[method] = out
        if f.ok and f.tf_h is not None:
            stop = f.tf_h - 1e-3 * max(o.bin_h, 1.0)
            ct = np.linspace(from_h, stop, 120)
            if method == "linear" and f.slope is not None and f.intercept is not None:
                ci = f.slope * ct + f.intercept
            else:
                k, p = f.k or 1.0, f.p or 1.0
                centre = ct + (o.bin_h / 2 if not counts else 0.0)
                with np.errstate(invalid="ignore", divide="ignore"):
                    lam = k * np.power(np.maximum(f.tf_h - centre, 1e-9), -p)
                    ci = 1.0 / lam
            curves[method] = {"t": [_at(o.start, float(x)) for x in ct], "inverse": _clean(ci)}
        sk = hindcast(method, t[m], rate[m], o.bin_h, counts, o.p, f, obs_h)
        so = sk.out()
        for h in so["hindcasts"]:
            h["cut"], h["tf"], h["lo"], h["hi"] = (
                _at(o.start, h.pop("cut_h")),
                _at(o.start, h.pop("tf_h")),
                _at(o.start, h.pop("lo_h")),
                _at(o.start, h.pop("hi_h")),
            )
        skills[method] = so
    if int(np.sum(m)) < 8:
        warnings.append("few bins in the fit window; widen it or shorten the bin")
    if counts and float(np.nansum(rate[m]) * o.bin_h) < 30:
        warnings.append("fewer than 30 events in the fit window")
    return {
        "label": LABEL,
        "reference_time": rfc(o.start),
        "fit_from": rfc(o.start + timedelta(hours=from_h)),
        "unit": KINDS[kind]["unit"],
        "counts": counts,
        "bins": {"t": [_at(o.start, float(x)) for x in t], "rate": _clean(rate), "inverse": _clean(inv)},
        "fits": fits,
        "curves": curves,
        "skill": skills,
        "observed_tf": None if o.observed_tf is None else rfc(o.observed_tf),
        "warnings": warnings,
        "computed_at": rfc(datetime.now(timezone.utc)),
    }
