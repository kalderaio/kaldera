"""Association: unassociated P and S picks grouped into candidate events by travel times from a grid of sources.

A grid over the location search volume (summit-centred, radius_km, from the summit's height down to max_depth_km,
spacing grid_km). Travel times from every node to every station in the volcano's velocity model: the layered model
when it has one (a straight ray through the layers, its time the sum of each layer's path length times its slowness;
first arrivals bend, but within a few tens of km and the tolerances below the difference is small), else the
homogeneous half-space. Taking the earliest unused P pick as the anchor, each node predicts an origin time and the
other stations' P and S times; picks within p_tolerance_s / s_tolerance_s of a prediction (the nearest, one per station
and phase) support the node. The node with the most supporting P stations, then S picks, then the smallest
squared residual, is the anchor's event when it has at least min_p P picks on at least min_stations stations. Its
picks are taken and the next anchor is tried; an anchor that makes no event is passed over. Deterministic: the same
picks give the same events in the same order (ties go to the lower node index).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

from .config import Model
from .geometry import Frame, Station
from .locate import Settings

METHOD = "assoc-grid-v1"


@dataclass(frozen=True)
class APick:
    """A pick to associate: its id, station (NET_STA), phase, and time in seconds."""

    id: str
    station: str
    phase: str
    time: float


@dataclass(frozen=True)
class Tuning:
    """The associator's settings (the volcano's picks.associator)."""

    min_stations: int = 3
    min_p: int = 3
    p_tolerance_s: float = 0.5
    s_tolerance_s: float = 1.0
    grid_km: float = 1.0
    window_s: float = 30.0

    @staticmethod
    def from_settings(d: dict[str, Any]) -> Tuning:
        """From the settings document's picks.associator, defaults for what it leaves out."""
        t = Tuning()
        return Tuning(
            int(d.get("min_stations", t.min_stations)),
            int(d.get("min_p", t.min_p)),
            float(d.get("p_tolerance_s", t.p_tolerance_s)),
            float(d.get("s_tolerance_s", t.s_tolerance_s)),
            float(d.get("grid_km", t.grid_km)),
            float(d.get("window_s", t.window_s)),
        )


@dataclass(frozen=True)
class Group:
    """An associated event: its picks, the node's position (km east, north, up) and the origin time."""

    picks: tuple[APick, ...]
    xyz: tuple[float, float, float]
    t0: float

    @property
    def stations(self) -> set[str]:
        """The stations with a pick."""
        return {p.station for p in self.picks}


def layered_time(model: Model, phase: str, src: np.ndarray, sta: tuple[float, float, float]) -> np.ndarray:
    """Straight-ray travel times through a 1-D model from sources (n, 3: east, north, up km) to a station."""
    dx, dy = src[:, 0] - sta[0], src[:, 1] - sta[1]
    horiz = np.hypot(dx, dy)
    z0 = -src[:, 2]  # depth below sea level
    z1 = -sta[2]
    top, bot = np.minimum(z0, z1), np.maximum(z0, z1)
    length = np.sqrt(horiz**2 + (bot - top) ** 2)
    tops = [la.top_km for la in model.layers]
    slow = [1 / (la.vp_km_s if phase == "P" else la.vs_km_s) for la in model.layers]
    t = np.zeros(len(src))
    span = np.maximum(bot - top, 1e-9)
    flat = bot - top < 1e-6
    for i, s in enumerate(slow):
        lo = -math.inf if i == 0 else tops[i]  # the first layer also fills everything above it
        hi = tops[i + 1] if i + 1 < len(tops) else math.inf
        inside = np.clip(np.minimum(bot, hi) - np.maximum(top, lo), 0, None)
        frac = np.where(flat, ((top >= lo) & (top < hi)).astype(float), inside / span)
        t += frac * length * s
    return t


class TravelTimes:
    """P and S times from every grid node to every station."""

    def __init__(
        self,
        settings: Settings,
        stations: dict[str, Station],
        names: Sequence[str],
        grid_km: float,
        model: Model | None = None,
    ) -> None:
        frame = Frame(settings.summit_lat, settings.summit_lon)
        r = settings.radius_km
        h = np.arange(-r, r + 1e-9, grid_km)
        top = settings.summit_elevation_m / 1000
        z = np.arange(top, -settings.max_depth_km - 1e-9, -grid_km)
        x, y, zz = np.meshgrid(h, h, z, indexing="ij")
        keep = np.hypot(x, y) <= r + 1e-9
        self.nodes = np.stack([x[keep], y[keep], zz[keep]], axis=1)
        self.names = list(names)
        self.index = {n: i for i, n in enumerate(self.names)}
        pos = [frame.to_local(stations[n].latitude, stations[n].longitude, stations[n].elevation_m) for n in self.names]
        self.p = np.zeros((len(self.nodes), len(self.names)))
        self.s = np.zeros_like(self.p)
        for j, xyz in enumerate(pos):
            if model is not None:
                self.p[:, j] = layered_time(model, "P", self.nodes, xyz)
                self.s[:, j] = layered_time(model, "S", self.nodes, xyz)
            else:
                d = np.linalg.norm(self.nodes - np.asarray(xyz)[None, :], axis=1)
                self.p[:, j] = d / settings.vp_km_s
                self.s[:, j] = d / (settings.vp_km_s / settings.vp_vs)


def _support(
    tt: np.ndarray, t0: np.ndarray, picks: list[APick], index: dict[str, int], tol: float
) -> tuple[np.ndarray, np.ndarray, list[list[int]]]:
    """For each node: how many stations have a pick within tol of the prediction (the nearest per station), the sum
    of squared residuals, and which picks (indices into picks, per node)."""
    n = len(t0)
    count = np.zeros(n, dtype=int)
    sq = np.zeros(n)
    best: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for k, p in enumerate(picks):
        j = index.get(p.station)
        if j is None:
            continue
        res = np.abs(p.time - (t0 + tt[:, j]))
        cur = best.get(p.station)
        if cur is None:
            best[p.station] = (res, np.full(n, k))
        else:
            better = res < cur[0]
            best[p.station] = (np.where(better, res, cur[0]), np.where(better, k, cur[1]))
    chosen: list[list[int]] = [[] for _ in range(n)]
    for res, which in best.values():
        ok = res <= tol
        count += ok
        sq += np.where(ok, res**2, 0)
        for i in np.flatnonzero(ok):
            chosen[i].append(int(which[i]))
    return count, sq, chosen


def associate(picks: Sequence[APick], tt: TravelTimes, tuning: Tuning) -> list[Group]:
    """Group the picks into events; picks of no event are left out."""
    ps = sorted((p for p in picks if p.phase == "P" and p.station in tt.index), key=lambda p: (p.time, p.station, p.id))
    ss = sorted((p for p in picks if p.phase == "S" and p.station in tt.index), key=lambda p: (p.time, p.station, p.id))
    used: set[str] = set()
    out: list[Group] = []
    max_tt = float(np.max(tt.s)) if tt.s.size else 0.0
    for anchor in ps:
        if anchor.id in used:
            continue
        t0 = anchor.time - tt.p[:, tt.index[anchor.station]]
        span = tuning.window_s + max_tt
        cand_p = [p for p in ps if p.id not in used and anchor.time - max_tt <= p.time <= anchor.time + span]
        cand_s = [p for p in ss if p.id not in used and anchor.time - max_tt <= p.time <= anchor.time + span]
        n_p, sq_p, ch_p = _support(tt.p, t0, cand_p, tt.index, tuning.p_tolerance_s)
        n_s, sq_s, ch_s = _support(tt.s, t0, cand_s, tt.index, tuning.s_tolerance_s)
        # The anchor must support its own node: a node where it is not the nearest P on its station is not its event.
        own = np.array([any(cand_p[k].id == anchor.id for k in ch) for ch in ch_p], dtype=bool)
        score = np.where(own, n_p * 1000 + n_s, -1).astype(float) - (sq_p + sq_s) / (1 + n_p + n_s) * 1e-3
        i = int(np.argmax(score))
        if score[i] < 0:
            continue
        group = [cand_p[k] for k in ch_p[i]] + [cand_s[k] for k in ch_s[i]]
        stations = {p.station for p in group}
        if n_p[i] < tuning.min_p or len(stations) < tuning.min_stations:
            continue
        used.update(p.id for p in group)
        node = tt.nodes[i]
        out.append(
            Group(
                tuple(sorted(group, key=lambda p: (p.time, p.station, p.phase))),
                (float(node[0]), float(node[1]), float(node[2])),
                float(t0[i]),
            )
        )
    return out
