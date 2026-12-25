"""A volcano's classification settings, from its catalogue configuration, with the generic defaults."""

from __future__ import annotations

from dataclasses import dataclass, field, fields
from typing import Any

CLASSES = [
    "vt",
    "lp",
    "hybrid",
    "vlp",
    "tremor",
    "rockfall",
    "pyroclastic_flow",
    "explosion",
    "tectonic",
    "noise",
]

# Generic thresholds for an andesitic volcano and a sensor usable up to about 20 Hz.
THRESHOLDS: dict[str, float] = {
    "noise_max_snr": 3.0,  # below: noise
    "explosion_min_infrasound_snr": 5.0,  # at or above, on the infrasound streams: explosion
    "vlp_max_peak_hz": 0.5,  # below: very-long-period
    "tectonic_min_sp_s": 3.0,  # S-P at or above: a tectonic event away from the volcano
    "impulsive_max_rise_s": 1.5,  # envelope rise at or below: impulsive onset
    "long_min_duration_s": 120.0,  # at or above: tremor (low frequency) or a pyroclastic flow (high, emergent)
    "pyroclastic_min_duration_s": 150.0,
    "rockfall_min_duration_s": 20.0,  # emergent, high frequency, at least this long: rockfall
    "hf_min_fi": -0.4,  # Frequency Index at or above: high-frequency content
    "vt_min_fi": -0.4,
    "lp_max_fi": -1.0,  # at or below: low-frequency; between this and vt_min_fi: hybrid
}

# The size of one unit of margin per measure; durations, frequencies and ratios on a log10 scale.
SCALES: dict[str, float] = {
    "snr": 0.15,
    "infrasound_snr": 0.15,
    "peak_hz": 0.15,
    "duration_s": 0.1,
    "sp_s": 0.5,
    "rise_s": 0.5,
    "fi": 0.25,
}


@dataclass
class Settings:
    """What the classifier reads for one volcano (its catalogue's classification settings)."""

    mode: str = "rules"
    model: str = ""
    streams: list[str] = field(default_factory=list)
    infrasound_streams: list[str] = field(default_factory=list)
    mapping: dict[str, str] = field(default_factory=dict)
    thresholds: dict[str, float] = field(default_factory=lambda: dict(THRESHOLDS))
    scales: dict[str, float] = field(default_factory=lambda: dict(SCALES))
    pre_s: float = 20.0
    post_s: float = 30.0
    default_duration_s: float = 30.0
    max_window_s: float = 600.0
    highpass_hz: float = 0.2
    lowpass_hz: float = 25.0
    smooth_s: float = 0.5
    envelope_k: float = 3.0
    fi_low_hz: tuple[float, float] = (1.0, 2.0)
    fi_high_hz: tuple[float, float] = (10.0, 20.0)
    bands_hz: list[tuple[float, float]] = field(
        default_factory=lambda: [(0.5, 1.0), (1.0, 2.0), (2.0, 4.0), (4.0, 8.0), (8.0, 16.0)]
    )
    min_examples: int = 30
    lag_s: float = 60.0  # how long after an event's window before it is classified, so its data are in


def settings(volcano: dict[str, Any]) -> Settings:
    """The volcano's settings over the defaults; classification streams default to its magnitude streams."""
    cfg = dict(volcano.get("classification") or {})
    s = Settings()
    names = {f.name for f in fields(Settings)}
    unknown = set(cfg) - names
    if unknown:
        raise ValueError(f"volcano {volcano.get('id')}: unknown classification settings {sorted(unknown)}")
    for k, v in cfg.items():
        if k in ("thresholds", "scales"):
            bad = set(v) - set(getattr(s, k))
            if bad:
                raise ValueError(f"volcano {volcano.get('id')}: unknown {k} {sorted(bad)}")
            getattr(s, k).update({n: float(x) for n, x in v.items()})
        elif k in ("fi_low_hz", "fi_high_hz"):
            setattr(s, k, (float(v[0]), float(v[1])))
        elif k == "bands_hz":
            try:
                s.bands_hz = [(float(lo), float(hi)) for lo, hi in v]
            except (TypeError, ValueError):
                s.bands_hz = []
            if not s.bands_hz or any(not 0 <= lo < hi for lo, hi in s.bands_hz):
                raise ValueError(f"volcano {volcano.get('id')}: bands_hz are [low, high] pairs with low < high")
        else:
            setattr(s, k, v)
    bad = set(s.mapping) - set(CLASSES)
    if bad:
        raise ValueError(f"volcano {volcano.get('id')}: mapping names unknown classes {sorted(bad)}")
    if s.mode not in ("rules", "model") or (s.mode == "model" and not s.model):
        raise ValueError(f"volcano {volcano.get('id')}: mode is rules, or model with a model path")
    if not s.streams:
        s.streams = list((volcano.get("magnitude") or {}).get("streams") or [])
    return s
