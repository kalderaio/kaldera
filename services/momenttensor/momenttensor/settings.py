"""Each volcano's moment tensor settings: the "moment_tensor" block of its settings in the events service (GET
/v1/volcanoes), with the layered velocity model from its "location" block (location.model, or one of
location.models by name)."""

from __future__ import annotations

import hashlib
import json
import math
import re
from dataclasses import asdict, dataclass
from typing import Any

from .greens import Earth

INVERSION_TYPES = ("full", "deviatoric", "double_couple")
_CHANNELS = re.compile(r"^[A-Z?*]{2}[A-Z0-9?*]$")


@dataclass(frozen=True)
class Layer:
    """A layer of the location model: its top (km below sea level, negative above), Vp and Vp/Vs."""

    top_km: float
    vp_km_s: float
    vp_vs: float = 1.73


@dataclass(frozen=True)
class VelocityModel:
    """A named 1-D model; homogeneous when it has one layer from the location's half-space velocity."""

    name: str
    layers: tuple[Layer, ...]
    version: int = 1

    @property
    def tag(self) -> str:
        """name-vN."""
        return f"{self.name}-v{self.version}"

    def earth(self, surface_elevation_km: float) -> Earth:
        """The elastic model below a free surface at this elevation: layers above it are cut away, density from
        Vp (Brocher 2005, Nafe-Drake), Qs = 50 Vs (km/s) and Qp = 2 Qs (Olsen et al. 2003)."""
        top = -surface_elevation_km
        layers = sorted(self.layers, key=lambda la: la.top_km)
        kept: list[Layer] = []
        for i, la in enumerate(layers):
            bottom = layers[i + 1].top_km if i + 1 < len(layers) else math.inf
            if bottom <= top + 1e-6:
                continue
            kept.append(Layer(max(la.top_km, top), la.vp_km_s, la.vp_vs))
        if not kept:
            kept = [Layer(top, layers[-1].vp_km_s, layers[-1].vp_vs)]
        kept[0] = Layer(top, kept[0].vp_km_s, kept[0].vp_vs)
        th = tuple((kept[i + 1].top_km - kept[i].top_km) * 1000 for i in range(len(kept) - 1))
        vp = tuple(la.vp_km_s * 1000 for la in kept)
        vs = tuple(la.vp_km_s / la.vp_vs * 1000 for la in kept)
        rho = tuple(density(la.vp_km_s) for la in kept)
        qs = tuple(50 * v / 1000 for v in vs)
        return Earth(th, vp, vs, rho, tuple(2 * q for q in qs), qs)


def density(vp_km_s: float) -> float:
    """kg/m³ from Vp (Brocher 2005, eq. 1, valid 1.5 to 8.5 km/s)."""
    v = min(max(vp_km_s, 1.5), 8.5)
    g = 1.6612 * v - 0.4721 * v**2 + 0.0671 * v**3 - 0.0043 * v**4 + 0.000106 * v**5
    return g * 1000


def _model(m: dict[str, Any]) -> VelocityModel:
    layers = tuple(
        Layer(float(la["top_km"]), float(la["vp_km_s"]), float(la.get("vp_vs", 1.73))) for la in m.get("layers") or []
    )
    if not layers or any(la.vp_km_s <= 0 or la.vp_vs <= 1 for la in layers):
        raise ValueError(f"velocity model {m.get('name')!r} needs layers with vp_km_s > 0 and vp_vs > 1")
    return VelocityModel(str(m.get("name") or "model"), layers, int(m.get("version") or 1))


@dataclass(frozen=True)
class Tuning:
    """One volcano's moment tensor settings."""

    volcano: str
    enabled: bool = False
    auto_min_magnitude: float = 2.5
    stations: tuple[str, ...] = ()  # NET.STA; empty: every station within max_distance_km
    channels: str = "HH?"
    band_hz: tuple[float, float] = (0.05, 0.5)
    model: str = ""
    inversion_type: str = "deviatoric"
    min_stations: int = 3
    max_distance_km: float = 50.0
    max_time_shift_s: float = 2.0
    window_s: float = 60.0
    summit_elevation_km: float = 0.0
    models: tuple[VelocityModel, ...] = ()

    def velocity_model(self, name: str = "") -> VelocityModel:
        """The model by name ("" for the setting's choice, then the location's own); ValueError when unknown."""
        want = name or self.model
        if not self.models:
            raise ValueError("the volcano has no velocity model")
        if not want:
            return self.models[0]
        for m in self.models:
            if m.name == want:
                return m
        raise ValueError(f"unknown velocity model {want!r}")

    def out(self) -> dict[str, Any]:
        """The API form."""
        d = asdict(self)
        d["stations"] = list(self.stations)
        d["band_hz"] = list(self.band_hz)
        d["models"] = [m.name for m in self.models]
        return d


def _band(v: Any, default: tuple[float, float]) -> tuple[float, float]:  # noqa: ANN401
    if not v:
        return default
    lo, hi = float(v[0]), float(v[1])
    if not 0 < lo < hi:
        raise ValueError("band_hz is [low, high] with 0 < low < high")
    return lo, hi


def tuning(volcano: str, v: dict[str, Any]) -> Tuning:
    """The tuning in a volcano's settings document (defaults where absent); ValueError when unusable."""
    s = v.get("moment_tensor") or {}
    loc = v.get("location") or {}
    models: list[VelocityModel] = []
    if loc.get("model"):
        models.append(_model(loc["model"]))
    for m in loc.get("models") or []:
        mm = _model(m)
        if all(x.name != mm.name for x in models):
            models.append(mm)
    if loc.get("vp_km_s"):
        models.append(
            VelocityModel("homogeneous", (Layer(-10.0, float(loc["vp_km_s"]), float(loc.get("vp_vs") or 1.73)),))
        )
    kind = str(s.get("inversion_type") or "deviatoric")
    if kind not in INVERSION_TYPES:
        raise ValueError(f"inversion_type {kind!r}")
    channels = str(s.get("channels") or "HH?")
    if not _CHANNELS.match(channels):
        raise ValueError(f"channels {channels!r}: a three-letter SEED pattern such as HH?")
    return Tuning(
        volcano=volcano,
        enabled=bool(s.get("enabled")),
        auto_min_magnitude=float(s.get("auto_min_magnitude", 2.5)),
        stations=tuple(str(x) for x in s.get("stations") or ()),
        channels=channels,
        band_hz=_band(s.get("band_hz"), (0.05, 0.5)),
        model=str(s.get("model") or ""),
        inversion_type=kind,
        min_stations=max(1, int(s.get("min_stations") or 3)),
        max_distance_km=float(s.get("max_distance_km") or 50.0),
        max_time_shift_s=min(float(s.get("max_time_shift_s", 2.0)), 8.0),
        window_s=float(s.get("window_s") or 60.0),
        summit_elevation_km=float((loc.get("summit") or {}).get("elevation_m", 0)) / 1000,
        models=tuple(models),
    )


def tunings(volcanoes: dict[str, dict[str, Any]]) -> dict[str, Tuning]:
    """Every volcano's tuning; a volcano with unusable settings is left out."""
    out = {}
    for vid, v in volcanoes.items():
        try:
            out[vid] = tuning(vid, v)
        except (ValueError, KeyError, TypeError):
            continue
    return out


def digest(*parts: Any) -> str:  # noqa: ANN401
    """A short stable hash of JSON-able parts."""
    return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()[:16]
