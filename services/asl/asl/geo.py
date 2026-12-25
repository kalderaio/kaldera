"""The search grid in a local frame (metres east and north of the summit, the twin's and the deformation service's
equirectangular frame), node heights from the twin's elevation model or, without one, a cone through the summit and
the stations, and source-station distances."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np
import numpy.typing as npt

from .settings import Summit, Tuning

Array = npt.NDArray[np.float64]
M_PER_DEG_LAT, M_PER_DEG_LON_EQ = 110574.0, 111320.0


def to_local(lat: float, lon: float, summit: Summit) -> tuple[float, float]:
    """Metres east and north of the summit."""
    c = math.cos(math.radians(summit.lat))
    return (lon - summit.lon) * M_PER_DEG_LON_EQ * c, (lat - summit.lat) * M_PER_DEG_LAT


def to_geo(e: float, n: float, summit: Summit) -> tuple[float, float]:
    """Latitude and longitude of a local point."""
    c = math.cos(math.radians(summit.lat))
    return summit.lat + n / M_PER_DEG_LAT, summit.lon + e / (M_PER_DEG_LON_EQ * c)


@dataclass(frozen=True)
class StationPos:
    """A station in the local frame."""

    code: str
    lat: float
    lon: float
    elevation_m: float
    e: float
    n: float


@dataclass(frozen=True)
class Terrain:
    """Heights on a square grid, row by row from the south-west corner; NaN where unknown."""

    e0: float
    n0: float
    step: float
    cols: int
    rows: int
    height: Array

    def at(self, e: Array, n: Array) -> Array:
        """Bilinear heights at the points; NaN outside or where a corner is unknown."""
        x = (e - self.e0) / self.step
        y = (n - self.n0) / self.step
        inside = (x >= 0) & (y >= 0) & (x <= self.cols - 1) & (y <= self.rows - 1)
        x = np.clip(x, 0, self.cols - 1.000001)
        y = np.clip(y, 0, self.rows - 1.000001)
        x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
        fx, fy = x - x0, y - y0
        h = self.height.reshape(self.rows, self.cols)
        z = (
            h[y0, x0] * (1 - fx) * (1 - fy)
            + h[y0, x0 + 1] * fx * (1 - fy)
            + h[y0 + 1, x0] * (1 - fx) * fy
            + h[y0 + 1, x0 + 1] * fx * fy
        )
        return np.where(inside, z, np.nan)


def terrain_from_scene(scene: dict[str, Any]) -> Terrain | None:
    """The terrain of the twin's volcano scene (GET /v1/volcanoes/{id}/scene), or None without one."""
    t = scene.get("terrain")
    if not isinstance(t, dict) or not t.get("cols"):
        return None
    h = np.array([np.nan if v is None else float(v) for v in t.get("elevation_m") or []], dtype=np.float64)
    cols, rows = int(t["cols"]), int(t.get("rows") or t["cols"])
    if h.size != cols * rows or not np.isfinite(h).any():
        return None
    return Terrain(float(t["e0_m"]), float(t["n0_m"]), float(t["step_m"]), cols, rows, h)


def cone(summit: Summit, stations: list[StationPos]) -> tuple[float, float]:
    """(slope, floor) of a cone through the summit and the stations' mean height at their mean distance."""
    if not stations:
        return 0.0, summit.elevation_m
    r = float(np.mean([math.hypot(s.e, s.n) for s in stations]))
    z = float(np.mean([s.elevation_m for s in stations]))
    slope = max(0.0, (summit.elevation_m - z) / r) if r > 1 else 0.0
    return slope, min(s.elevation_m for s in stations) - 500.0


@dataclass(frozen=True)
class GridNodes:
    """Every node of a volcano's grid: east, north and height, and where the heights came from."""

    side: int
    spacing: float
    e: Array
    n: Array
    z: Array
    source: str  # dem or cone

    @property
    def size(self) -> int:
        """Number of nodes."""
        return int(self.e.size)

    def edge(self, i: int) -> bool:
        """Whether node i lies on the grid's border."""
        r, c = divmod(i, self.side)
        return r in (0, self.side - 1) or c in (0, self.side - 1)


def make_grid(tune: Tuning, stations: list[StationPos], terrain: Terrain | None) -> GridNodes:
    """The volcano's grid with heights from the terrain where it covers the node, else the cone."""
    assert tune.summit is not None
    side, half = tune.grid.side, tune.grid.half_width_km * 1000.0
    axis = np.linspace(-half, half, side)
    ge, gn = np.meshgrid(axis, axis)
    e, n = ge.ravel(), gn.ravel()
    slope, floor = cone(tune.summit, stations)
    z = np.maximum(tune.summit.elevation_m - slope * np.hypot(e, n), floor)
    source = "cone"
    if terrain is not None:
        zt = terrain.at(e, n)
        ok = np.isfinite(zt)
        if ok.mean() > 0.5:
            z = np.where(ok, zt, z)
            source = "dem"
    return GridNodes(side, float(axis[1] - axis[0]) if side > 1 else 0.0, e, n, z, source)


def distances(grid: GridNodes, stations: list[StationPos]) -> Array:
    """Slant distance in metres from every node to every station, [nodes, stations], at least half a spacing."""
    se = np.array([s.e for s in stations])
    sn = np.array([s.n for s in stations])
    sz = np.array([s.elevation_m for s in stations])
    d = np.sqrt(
        (grid.e[:, None] - se[None, :]) ** 2
        + (grid.n[:, None] - sn[None, :]) ** 2
        + (grid.z[:, None] - sz[None, :]) ** 2
    )
    return np.asarray(np.maximum(d, max(grid.spacing / 2, 1.0)), dtype=np.float64)


def slant(e: float, n: float, z: float, s: StationPos) -> float:
    """Slant distance in metres from a point to a station, at least 1 m."""
    return max(1.0, math.sqrt((e - s.e) ** 2 + (n - s.n) ** 2 + (z - s.elevation_m) ** 2))
