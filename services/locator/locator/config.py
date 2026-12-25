"""A volcano's location settings, from GET /v1/volcanoes ("location")."""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
from dataclasses import asdict, dataclass, field, fields, replace
from pathlib import Path
from typing import Any

from .locate import Settings

NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
HOMOGENEOUS = "homogeneous"


def data_dir() -> Path:
    """Where the locator keeps its travel-time grids and station corrections ($LOCATOR_DATA)."""
    return Path(os.environ.get("LOCATOR_DATA") or Path(tempfile.gettempdir()) / "locator")


@dataclass(frozen=True)
class Layer:
    """A layer of a 1-D model: its top (km below sea level, negative above), Vp and Vp/Vs."""

    top_km: float
    vp_km_s: float
    vp_vs: float = 1.73

    @property
    def vs_km_s(self) -> float:
        """The S velocity."""
        return self.vp_km_s / self.vp_vs


@dataclass(frozen=True)
class Model:
    """A layered velocity model. Its name and version name the origins it produces."""

    name: str
    layers: tuple[Layer, ...]
    version: int = 1
    calibrated: bool = False

    @property
    def tag(self) -> str:
        """The model in method names: name-vN."""
        return f"{self.name}-v{self.version}"

    def describe(self) -> str:
        """A short description, recorded as the origin's earth model."""
        state = "calibrated" if self.calibrated else "uncalibrated"
        return f"{self.tag}, {len(self.layers)} layers, {state}"

    def digest(self) -> str:
        """A hash of what the travel times depend on."""
        return hashlib.sha256(json.dumps([asdict(la) for la in self.layers]).encode()).hexdigest()

    @staticmethod
    def parse(m: dict[str, Any]) -> Model:
        """A model from its settings; ValueError when unusable."""
        name = str(m.get("name", ""))
        if not NAME_RE.match(name):
            raise ValueError(f"model name {name!r}: lower-case letters, digits and dashes")
        layers = tuple(
            Layer(float(la["top_km"]), float(la["vp_km_s"]), float(la.get("vp_vs", 1.73))) for la in m.get("layers", [])
        )
        if not layers:
            raise ValueError("model needs at least one layer")
        tops = [la.top_km for la in layers]
        if tops != sorted(tops) or len(set(tops)) != len(tops):
            raise ValueError("model layers must be in order of increasing top_km")
        if any(la.vp_km_s <= 0 or la.vp_vs <= 1 for la in layers):
            raise ValueError("model layers need vp_km_s > 0 and vp_vs > 1")
        return Model(name, layers, int(m.get("version", 1)), bool(m.get("calibrated", False)))


@dataclass(frozen=True)
class Search:
    """NonLinLoc's settings: the travel-time grid spacing, the model error and the time allowed per event."""

    grid_km: float = 0.1
    model_error_fraction: float = 0.02  # of the travel time
    model_error_min_s: float = 0.01
    model_error_max_s: float = 0.5
    timeout_s: float = 60.0
    max_rms_s: float = 0.5  # a worse fit is not written: the picks do not fit a source in the volume
    station_radius_km: float = 0.0  # stations used; 0 means twice the search radius


@dataclass(frozen=True)
class Corrections:
    """Station delays per station and phase, from `locator corrections`, applied only when enabled."""

    enabled: bool = False
    path: str = ""
    max_rms_s: float = 0.15
    min_phases: int = 8
    max_gap_deg: float = 180.0
    max_ellipsoid_km: float = 2.0
    iterations: int = 3


@dataclass(frozen=True)
class Relocation:
    """Relative relocation: which pairs are correlated, the windows and filter, and GrowClust's thresholds."""

    max_pair_km: float = 2.0
    max_neighbours: int = 20
    min_cc: float = 0.7
    catalogue_cc: float = 0.7  # the weight GrowClust gives a differential time from picks alone
    p_window_s: tuple[float, float] = (-0.1, 0.4)
    s_window_s: tuple[float, float] = (-0.2, 0.8)
    max_lag_s: float = 0.15
    filter_hz: tuple[float, float] = (2.0, 15.0)
    max_rms_s: float = 0.2
    bootstrap: int = 30
    min_stations: int = 3


@dataclass(frozen=True)
class Volcano:
    """Everything the locator needs for one volcano."""

    id: str
    settings: Settings
    method: str = "homogeneous"
    model: Model | None = None
    search: Search = field(default_factory=Search)
    corrections: Corrections = field(default_factory=Corrections)
    relocation: Relocation = field(default_factory=Relocation)
    alternatives: tuple[Model, ...] = ()  # location.models: other layered models analysts may locate in

    @property
    def nonlinloc(self) -> bool:
        """Whether events are located with NonLinLoc in the layered model."""
        return self.method == "nonlinloc" and self.model is not None

    @property
    def models(self) -> dict[str, Model]:
        """Every layered model by name: the volcano's own first, then the alternatives."""
        out = {self.model.name: self.model} if self.model else {}
        for m in self.alternatives:
            out.setdefault(m.name, m)
        return out

    def in_model(self, name: str | None) -> Volcano:
        """The volcano located in another of its models: a layered model by name, or "homogeneous" for the
        half-space. Station corrections belong to the volcano's own model and are dropped for another.
        ValueError for an unknown name."""
        if not name or (self.model is not None and name == self.model.name and self.nonlinloc):
            return self
        if name == HOMOGENEOUS:
            return replace(self, method="homogeneous")
        m = self.models.get(name)
        if m is None:
            raise ValueError(f"unknown velocity model {name!r}")
        same = self.model is not None and m.name == self.model.name
        return replace(self, method="nonlinloc", model=m, corrections=self.corrections if same else Corrections())


def _known(cls: Any, d: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    names = {f.name for f in fields(cls)}
    return {k: tuple(v) if isinstance(v, list) else v for k, v in d.items() if k in names}


def from_volcano(v: dict[str, Any]) -> Volcano | None:
    """The settings, or None when the volcano has no location configuration. ValueError when they are unusable."""
    settings = Settings.from_volcano(v)
    if settings is None:
        return None
    loc = v.get("location") or {}
    model = Model.parse(loc["model"]) if loc.get("model") else None
    method = loc.get("method") or ("nonlinloc" if model else "homogeneous")
    if method not in ("nonlinloc", "homogeneous"):
        raise ValueError(f"location method {method!r}")
    if method == "nonlinloc" and model is None:
        raise ValueError("location method nonlinloc needs a model")
    alternatives = tuple(Model.parse(m) for m in loc.get("models") or [])
    names = [m.name for m in alternatives]
    if len(set(names)) != len(names) or HOMOGENEOUS in names:
        raise ValueError("location models need unique names other than homogeneous")
    return Volcano(
        id=str(v["id"]),
        settings=settings,
        method=method,
        model=model,
        search=Search(**_known(Search, loc.get("search") or {})),
        corrections=Corrections(**_known(Corrections, loc.get("corrections") or {})),
        relocation=Relocation(**_known(Relocation, loc.get("relocation") or {})),
        alternatives=alternatives,
    )
