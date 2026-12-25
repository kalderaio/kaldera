"""Each volcano's ASL and DR settings: the "asl" block of its settings in the events service (GET /v1/volcanoes),
which validates them and fills their defaults; the grid is centred on location.summit."""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass(frozen=True)
class Grid:
    """The search grid: a square of half_width_km around the summit, nodes spacing_m apart."""

    half_width_km: float = 6.0
    spacing_m: float = 120.0

    @property
    def side(self) -> int:
        """Nodes per side."""
        return round(2 * self.half_width_km * 1000 / self.spacing_m) + 1


@dataclass(frozen=True)
class Dr:
    """Reduced displacement, and its alarm (off when alarm_cm2 is 0)."""

    enabled: bool = True
    alarm_cm2: float = 0.0
    alarm_minutes: int = 10


@dataclass(frozen=True)
class Summit:
    """The vent the grid is centred on."""

    lat: float
    lon: float
    elevation_m: float


@dataclass(frozen=True)
class Tuning:
    """One volcano's ASL and DR settings."""

    volcano: str
    enabled: bool = False
    stations: tuple[str, ...] = ()
    channel: str = "HHZ"
    band_hz: tuple[float, float] = (5.0, 10.0)
    window_s: int = 60
    step_s: int = 60
    lag_s: int = 120
    wave: str = "surface"
    q: float = 50.0
    speed_km_s: float = 1.5
    grid: Grid = field(default_factory=Grid)
    min_stations: int = 4
    site_factors: dict[str, float] = field(default_factory=dict)
    dr: Dr = field(default_factory=Dr)
    summit: Summit | None = None
    vs_km_s: float = 3.0 / 1.73

    @property
    def centre_hz(self) -> float:
        """The band's geometric centre, the frequency of the attenuation term and the surface-wave wavelength."""
        return math.sqrt(self.band_hz[0] * self.band_hz[1])

    @property
    def spreading(self) -> float:
        """The geometric spreading exponent: 0.5 for surface waves, 1 for body waves."""
        return 0.5 if self.wave == "surface" else 1.0

    @property
    def attenuation_per_m(self) -> float:
        """B in exp(-B r): pi f / (Q beta), per metre."""
        return math.pi * self.centre_hz / (self.q * self.speed_km_s * 1000.0)

    @property
    def active(self) -> bool:
        """Whether there is anything to compute (ASL or DR on, and a summit to centre on)."""
        return self.summit is not None and (self.enabled or self.dr.enabled) and bool(self.stations)

    def site(self, station: str) -> float:
        """A station's site amplification factor (1 when not set)."""
        return float(self.site_factors.get(station, 1.0))

    @property
    def signature(self) -> str:
        """Changes when the grid or the amplitude model would change."""
        key = [
            list(self.stations),
            self.grid.half_width_km,
            self.grid.spacing_m,
            self.wave,
            self.q,
            self.speed_km_s,
            list(self.band_hz),
            None if self.summit is None else [self.summit.lat, self.summit.lon, self.summit.elevation_m],
        ]
        return hashlib.sha256(json.dumps(key).encode()).hexdigest()[:12]

    def out(self) -> dict[str, Any]:
        """The API form."""
        d = asdict(self)
        d["stations"] = list(self.stations)
        d["band_hz"] = list(self.band_hz)
        d["grid"]["side"] = self.grid.side
        d["signature"] = self.signature
        return d


def _pair(v: Any, default: tuple[float, float]) -> tuple[float, float]:  # noqa: ANN401
    if isinstance(v, (list, tuple)) and len(v) == 2:
        return float(v[0]), float(v[1])
    return default


def tuning(volcano: str, v: dict[str, Any]) -> Tuning:
    """The tuning in a volcano's settings document (defaults where absent)."""
    s = v.get("asl") or {}
    loc = v.get("location") or {}
    g, d = s.get("grid") or {}, s.get("dr") or {}
    sm = loc.get("summit") or {}
    summit = None
    if sm.get("lat") is not None and sm.get("lon") is not None and (sm.get("lat") or sm.get("lon")):
        summit = Summit(float(sm["lat"]), float(sm["lon"]), float(sm.get("elevation_m") or 0))
    vp, vpvs = float(loc.get("vp_km_s") or 3.0), float(loc.get("vp_vs") or 1.73)
    return Tuning(
        volcano=volcano,
        enabled=bool(s.get("enabled")),
        stations=tuple(s.get("stations") or v.get("stations") or ()),
        channel=str(s.get("channel") or "HHZ"),
        band_hz=_pair(s.get("band_hz"), (5.0, 10.0)),
        window_s=int(s.get("window_s") or 60),
        step_s=int(s.get("step_s") or 60),
        lag_s=int(s.get("lag_s") or 120),
        wave=str(s.get("wave") or "surface"),
        q=float(s.get("q") or 50),
        speed_km_s=float(s.get("speed_km_s") or 1.5),
        grid=Grid(float(g.get("half_width_km") or 6), float(g.get("spacing_m") or 120)),
        min_stations=int(s.get("min_stations") or 4),
        site_factors={str(k): float(x) for k, x in (s.get("site_factors") or {}).items()},
        dr=Dr(
            bool(d.get("enabled", True)) if s else False,
            float(d.get("alarm_cm2") or 0),
            int(d.get("alarm_minutes") or 10),
        ),
        summit=summit,
        vs_km_s=vp / vpvs,
    )


def tunings(volcanoes: dict[str, dict[str, Any]]) -> dict[str, Tuning]:
    """Every volcano's tuning, on or not."""
    return {vid: tuning(vid, v) for vid, v in volcanoes.items()}
