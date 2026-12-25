"""Each volcano's similarity settings: the "similarity" block of its settings in the events service (GET
/v1/volcanoes), which validates them and fills their defaults. Changing what the windows are made of (stations,
channel, band, phase, window) changes the signature, and the events are processed again."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass(frozen=True)
class Match:
    """Template matching."""

    mad_multiplier: float = 9.0
    min_stations: int = 2
    lag_s: int = 120


@dataclass(frozen=True)
class Alarm:
    """A jump in a family's rate."""

    window_h: int = 6
    baseline_days: int = 7
    factor: float = 4.0
    min_events: int = 5


@dataclass(frozen=True)
class Tuning:
    """One volcano's similarity settings."""

    volcano: str
    enabled: bool = False
    stations: tuple[str, ...] = ()
    channel: str = "HHZ"
    band_hz: tuple[float, float] = (2.0, 10.0)
    phase: str = "P"
    pre_s: float = 0.5
    post_s: float = 4.0
    max_lag_s: float = 0.5
    cc_threshold: float = 0.8
    min_stations: int = 2
    lookback_days: int = 30
    match: Match = field(default_factory=Match)
    alarm: Alarm = field(default_factory=Alarm)
    vp_km_s: float = 3.0
    vp_vs: float = 1.73

    @property
    def signature(self) -> str:
        """Changes when the windows would be made differently."""
        key = [list(self.stations), self.channel, list(self.band_hz), self.phase, self.pre_s, self.post_s]
        return hashlib.sha256(json.dumps(key).encode()).hexdigest()[:12]

    def out(self) -> dict[str, Any]:
        """The API form."""
        d = asdict(self)
        d["stations"] = list(self.stations)
        d["band_hz"] = list(self.band_hz)
        d["signature"] = self.signature
        return d


def tuning(volcano: str, v: dict[str, Any]) -> Tuning:
    """The tuning in a volcano's settings document (defaults where absent)."""
    s = v.get("similarity") or {}
    loc = v.get("location") or {}
    m, a = s.get("match") or {}, s.get("alarm") or {}
    min_st = int(s.get("min_stations") or 2)
    return Tuning(
        volcano=volcano,
        enabled=bool(s.get("enabled")),
        stations=tuple(s.get("stations") or v.get("stations") or ()),
        channel=str(s.get("channel") or "HHZ"),
        band_hz=(float((s.get("band_hz") or (2, 10))[0]), float((s.get("band_hz") or (2, 10))[1])),
        phase=str(s.get("phase") or "P"),
        pre_s=float(s.get("pre_s", 0.5)),
        post_s=float(s.get("post_s") or 4.0),
        max_lag_s=float(s.get("max_lag_s") or 0.5),
        cc_threshold=float(s.get("cc_threshold") or 0.8),
        min_stations=min_st,
        lookback_days=int(s.get("lookback_days") or 30),
        match=Match(
            float(m.get("mad_multiplier") or 9), int(m.get("min_stations") or min_st), int(m.get("lag_s") or 120)
        ),
        alarm=Alarm(
            int(a.get("window_h") or 6),
            int(a.get("baseline_days") or 7),
            float(a.get("factor") or 4),
            int(a.get("min_events") or 5),
        ),
        vp_km_s=float(loc.get("vp_km_s") or 3.0),
        vp_vs=float(loc.get("vp_vs") or 1.73),
    )


def tunings(volcanoes: dict[str, dict[str, Any]]) -> dict[str, Tuning]:
    """Every volcano's tuning, enabled or not."""
    return {vid: tuning(vid, v) for vid, v in volcanoes.items()}
