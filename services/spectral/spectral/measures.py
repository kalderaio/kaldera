"""The measures of one window of samples: band amplitudes from a single spectrum, and their ratios."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy import fft

Band = tuple[float, float]

MAX_SSAM_BANDS = 16
TAPER = 5.0


@dataclass(frozen=True)
class Config:
    """Bands in Hz. FI is log10(upper / lower); DSAR is numerator / denominator."""

    ssam: tuple[Band, ...]
    fi_lower: Band
    fi_upper: Band
    dsar_num: Band
    dsar_den: Band


@dataclass(frozen=True)
class Measures:
    """One window's values; None where a band is above Nyquist or a ratio is undefined."""

    ssam: tuple[float | None, ...]
    fi: float | None
    dsar: float | None


def log_bands(lo: float, hi: float, n: int) -> tuple[Band, ...]:
    """n log-spaced bands covering lo to hi."""
    edges = [lo * (hi / lo) ** (k / n) for k in range(n + 1)]
    return tuple((edges[k], edges[k + 1]) for k in range(n))


def _band(name: str, b: object) -> Band:
    if not (
        isinstance(b, (list, tuple))
        and len(b) == 2
        and all(isinstance(x, (int, float)) and math.isfinite(x) for x in b)
    ):
        raise ValueError(f"{name}: a band is [low, high] in Hz")
    lo, hi = float(b[0]), float(b[1])
    if not 0 < lo < hi:
        raise ValueError(f"{name}: band {lo}-{hi} Hz is empty")
    return (lo, hi)


DEFAULTS: dict[str, Any] = {
    "ssam": {"low_hz": 0.25, "high_hz": 25, "bands": 16},
    "fi": {"lower": [1, 2], "upper": [10, 20]},
    "dsar": {"numerator": [4.5, 8], "denominator": [8, 16]},
}


def config_from_settings(s: Mapping[str, Any]) -> Config:
    """Bands from a volcano's spectral settings (ssam, fi, dsar); what is missing takes DEFAULTS. Raises ValueError."""
    ssam = {**DEFAULTS["ssam"], **(s.get("ssam") or {})}
    fi = {**DEFAULTS["fi"], **(s.get("fi") or {})}
    ds = {**DEFAULTS["dsar"], **(s.get("dsar") or {})}
    lo, hi = _band("ssam", [ssam["low_hz"], ssam["high_hz"]])
    n = ssam["bands"]
    if not isinstance(n, int) or not 1 <= n <= MAX_SSAM_BANDS:
        raise ValueError(f"ssam: the number of bands must be a whole number from 1 to {MAX_SSAM_BANDS}")
    return Config(
        ssam=log_bands(lo, hi, n),
        fi_lower=_band("fi.lower", fi["lower"]),
        fi_upper=_band("fi.upper", fi["upper"]),
        dsar_num=_band("dsar.numerator", ds["numerator"]),
        dsar_den=_band("dsar.denominator", ds["denominator"]),
    )


def _taper(n: int, k: int) -> np.ndarray:
    w = np.ones(n)
    k = min(k, n // 2)
    if k > 0:
        ramp = 0.5 * (1 - np.cos(np.pi * np.arange(k) / k))
        w[:k], w[n - k :] = ramp, ramp[::-1]
    return w


def measure(x: np.ndarray, present: np.ndarray, inner: slice, rate: float, cfg: Config) -> Measures:
    """Measures of the samples x[inner], computed from the whole window x so the band edges settle.

    present marks real samples; the rest are gaps and do not count. inner must hold present samples.
    """
    nyq = rate / 2
    mean = float(np.mean(x[present]))
    y = np.where(present, x - mean, 0.0) * _taper(len(x), round(TAPER * rate))
    n = fft.next_fast_len(len(x), real=True)
    spec = fft.rfft(y, n)
    f = fft.rfftfreq(n, 1 / rate)
    keep = present[inner]

    def part(s: np.ndarray, b: Band) -> np.ndarray:
        out: np.ndarray = np.abs(fft.irfft(np.where((f >= b[0]) & (f < b[1]), s, 0), n)[: len(x)][inner][keep])
        return out

    def fits(*bands: Band) -> bool:
        return all(b[1] <= nyq for b in bands)

    ssam = tuple(float(np.mean(part(spec, b))) if fits(b) else None for b in cfg.ssam)

    fi = None
    if fits(cfg.fi_lower, cfg.fi_upper):
        lower, upper = float(np.mean(part(spec, cfg.fi_lower))), float(np.mean(part(spec, cfg.fi_upper)))
        if lower > 0 and upper > 0:
            fi = math.log10(upper / lower)

    dsar = None
    if fits(cfg.dsar_num, cfg.dsar_den):
        with np.errstate(divide="ignore", invalid="ignore"):
            disp = np.where(f > 0, spec / (2j * np.pi * f), 0)
        num, den = float(np.median(part(disp, cfg.dsar_num))), float(np.median(part(disp, cfg.dsar_den)))
        if num > 0 and den > 0:
            dsar = num / den
    return Measures(ssam=ssam, fi=fi, dsar=dsar)
