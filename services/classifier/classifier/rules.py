"""Rules mode: thresholds on the measures give a signal class, with a confidence from the margin to them."""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from .settings import Settings

LOG_SCALE = {"snr", "infrasound_snr", "peak_hz", "duration_s"}
OPTIONAL = {"sp_s", "infrasound_snr"}  # absent when there is no S pick or no infrasound stream: a plain no

# test: (measure, threshold, comparison)
TESTS: dict[str, tuple[str, str, str]] = {
    "noise": ("snr", "noise_max_snr", "<"),
    "explosion": ("infrasound_snr", "explosion_min_infrasound_snr", ">="),
    "vlp": ("peak_hz", "vlp_max_peak_hz", "<"),
    "tectonic": ("sp_s", "tectonic_min_sp_s", ">="),
    "long": ("duration_s", "long_min_duration_s", ">="),
    "pyroclastic_long": ("duration_s", "pyroclastic_min_duration_s", ">="),
    "rockfall_long": ("duration_s", "rockfall_min_duration_s", ">="),
    "high_frequency": ("fi", "hf_min_fi", ">="),
    "impulsive": ("rise_s", "impulsive_max_rise_s", "<="),
    "vt_fi": ("fi", "vt_min_fi", ">="),
    "lp_fi": ("fi", "lp_max_fi", "<="),
}


@dataclass
class Decision:
    """A signal class, how sure the rules are, and the class the closest threshold would have given instead."""

    signal_class: str
    confidence: float
    alternative: str | None = None
    margins: dict[str, float] = field(default_factory=dict)  # per test on the path, in scale units


def _g(name: str, x: float) -> float:
    return math.log10(max(x, 1e-9)) if name in LOG_SCALE else x


def _tree(f: dict[str, float], s: Settings, flip: str | None) -> tuple[str, dict[str, float]]:
    margins: dict[str, float] = {}

    def test(name: str) -> bool:
        feature, key, op = TESTS[name]
        thr = s.thresholds[key]
        if feature not in f:
            margins.setdefault(name, math.inf if feature in OPTIONAL else 0.0)
            out = False
        else:
            x = f[feature]
            margins.setdefault(name, abs(_g(feature, x) - _g(feature, thr)) / s.scales[feature])
            out = x < thr if op == "<" else x >= thr if op == ">=" else x <= thr
        return (not out) if name == flip else out

    if test("noise"):
        return "noise", margins
    if s.infrasound_streams and test("explosion"):
        return "explosion", margins
    if test("vlp"):
        return "vlp", margins
    if test("tectonic"):
        return "tectonic", margins
    if test("long"):
        if not test("high_frequency"):
            return "tremor", margins
        if not test("impulsive") and test("pyroclastic_long"):
            return "pyroclastic_flow", margins
    if test("high_frequency") and not test("impulsive") and test("rockfall_long"):
        return "rockfall", margins
    if test("vt_fi"):
        return "vt", margins
    if test("lp_fi"):
        return "lp", margins
    return "hybrid", margins


def decide(features: dict[str, float], s: Settings) -> Decision:
    """The signal class of an event from its measures.

    The confidence is 0.5 + 0.5·tanh(m), m the smallest margin among the tests that would change the class if they
    went the other way; the alternative is the class that closest test gives.
    """
    cls, margins = _tree(features, s, None)
    alt, m = None, math.inf
    for name in sorted(margins, key=lambda n: margins[n]):
        other, _ = _tree(features, s, name)
        if other != cls:
            alt, m = other, margins[name]
            break
    conf = 1.0 if math.isinf(m) else 0.5 + 0.5 * math.tanh(m)
    return Decision(cls, round(conf, 3), alt, {k: round(v, 3) for k, v in margins.items() if math.isfinite(v)})
