"""Each volcano's ambient-noise settings: the "noise" block of its settings in the events service (GET
/v1/volcanoes), which validates them and fills their defaults. A pair "NET.A-NET.B" is cross-correlated; a single
station "NET.A" is autocorrelated. Changing what a correlation is made of (channel, band, lag) changes the
signature, and the stored days are made again."""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict, dataclass
from typing import Any

from .dvv import Params

WINDOW_S = 1800.0


@dataclass(frozen=True)
class Noise:
    """One volcano's dv/v settings."""

    volcano: str
    enabled: bool = False
    pairs: tuple[str, ...] = ()
    channel: str = "HHZ"
    band_hz: tuple[float, float] = (0.5, 2.0)
    max_lag_s: float = 30.0
    coda_s: tuple[float, float] = (5.0, 25.0)
    stack_days: int = 5
    reference_days: int = 0
    max_stretch: float = 0.02
    lookback_days: int = 30

    @property
    def fs(self) -> float:
        """The working rate: five samples per period of the band's top, at least 10 Hz."""
        return float(max(10, math.ceil(5 * self.band_hz[1])))

    @property
    def params(self) -> Params:
        """The correlation and stretching parameters."""
        return Params(
            band_hz=self.band_hz,
            fs=self.fs,
            window_s=WINDOW_S,
            max_lag_s=self.max_lag_s,
            coda_s=self.coda_s,
            max_stretch=self.max_stretch,
            stack_days=self.stack_days,
        )

    @property
    def signature(self) -> str:
        """Changes when a day's correlation would be made differently."""
        key = [self.channel, list(self.band_hz), self.fs, self.max_lag_s, WINDOW_S]
        return hashlib.sha256(json.dumps(key).encode()).hexdigest()[:12]

    def stations(self) -> list[str]:
        """Every station the pairs use."""
        out: set[str] = set()
        for p in self.pairs:
            out.update(p.split("-"))
        return sorted(out)

    def out(self) -> dict[str, Any]:
        """The API form."""
        d = asdict(self)
        d["pairs"] = list(self.pairs)
        d["band_hz"] = list(self.band_hz)
        d["coda_s"] = list(self.coda_s)
        d["signature"] = self.signature
        d["sample_rate_hz"] = self.fs
        return d


def _pair(
    v: float | int | str | list[Any] | tuple[Any, ...] | None, default: tuple[float, float]
) -> tuple[float, float]:
    if isinstance(v, (list, tuple)) and len(v) == 2:
        return float(v[0]), float(v[1])
    return default


def noise(volcano: str, v: dict[str, Any]) -> Noise:
    """The noise settings in a volcano's document (defaults where absent)."""
    s = v.get("noise") or {}
    return Noise(
        volcano=volcano,
        enabled=bool(s.get("enabled")),
        pairs=tuple(str(p) for p in s.get("pairs") or ()),
        channel=str(s.get("channel") or "HHZ"),
        band_hz=_pair(s.get("band_hz"), (0.5, 2.0)),
        max_lag_s=float(s.get("max_lag_s") or 30.0),
        coda_s=_pair(s.get("coda_s"), (5.0, 25.0)),
        stack_days=int(s.get("stack_days") or 5),
        reference_days=int(s.get("reference_days") or 0),
        max_stretch=float(s.get("max_stretch") or 0.02),
        lookback_days=int(s.get("lookback_days") or 30),
    )


def tunings(volcanoes: dict[str, dict[str, Any]]) -> dict[str, Noise]:
    """Every volcano's noise settings, enabled or not."""
    return {vid: noise(vid, v) for vid, v in volcanoes.items()}
