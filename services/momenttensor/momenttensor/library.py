"""Green's function tables computed at run time and cached on disk ($MOMENTTENSOR_DATA), one file per model,
sampling and source depth, holding every distance node out to the volcano's maximum distance."""

from __future__ import annotations

import logging
import math
import os
import tempfile
import threading
from collections import OrderedDict
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np

from . import greens
from .settings import digest

LOG = logging.getLogger("momenttensor.library")
DEPTH_STEP_M = 500.0
DISTANCE_STEP_M = 250.0
PRE_S = 10.0  # Green's functions start this long before the origin time
MAX_SHIFT_S = 8.0


def data_dir() -> Path:
    """Where Green's functions are cached ($MOMENTTENSOR_DATA)."""
    return Path(os.environ.get("MOMENTTENSOR_DATA") or Path(tempfile.gettempdir()) / "momenttensor")


@dataclass(frozen=True)
class Sampling:
    """The time axis shared by data and Green's functions for a band and window."""

    dt: float
    n_pre: int  # samples before the origin time
    n_keep: int  # samples kept per Green's function
    nt: int  # samples computed (longer, against wrap-around)
    f_max: float

    @staticmethod
    def for_band(band_hz: tuple[float, float], window_s: float) -> Sampling:
        """Five samples per period of the band's upper corner, the window plus the largest shift either side."""
        hi = band_hz[1]
        dt = 1 / (5 * hi)
        n_pre = math.ceil(PRE_S / dt)
        n_keep = n_pre + math.ceil((window_s + MAX_SHIFT_S) / dt) + 1
        nt = 1 << math.ceil(math.log2(1.6 * n_keep))
        return Sampling(dt, n_pre, n_keep, nt, 2.5 * hi)

    def grid(self) -> greens.Grid:
        """The Green's function grid."""
        return greens.Grid(
            dt=self.dt,
            nt=self.nt,
            t0=-self.n_pre * self.dt,
            f_max=self.f_max,
            stf_s=2 * self.dt,
            t_use=self.n_keep * self.dt,
        )


def depth_node(depth_m: float) -> float:
    """The source depth Green's functions are computed for."""
    return max(DEPTH_STEP_M, round(depth_m / DEPTH_STEP_M) * DEPTH_STEP_M)


def distance_index(distance_m: float) -> int:
    """The distance node nearest a station."""
    return round(distance_m / DISTANCE_STEP_M)


class Library:
    """Green's function tables by model, sampling, depth node and maximum distance; on disk and a few in memory."""

    def __init__(self, root: Path | None = None, keep: int = 8) -> None:
        self.root = root or data_dir()
        self.keep = keep
        self._mem: OrderedDict[str, np.ndarray] = OrderedDict()
        self._lock = threading.Lock()
        self.computed = 0

    def key(self, earth: greens.Earth, sampling: Sampling, max_distance_m: float) -> str:
        """The hash naming a table set: model, grid, band (through the sampling) and code version."""
        return digest(greens.VERSION, asdict(earth), asdict(sampling), DISTANCE_STEP_M, max_distance_m)

    def table(self, earth: greens.Earth, depth_m: float, sampling: Sampling, max_distance_m: float) -> np.ndarray:
        """(n_distances, 10, n_keep) float32 for the depth node nearest depth_m, computed when missing."""
        max_d = math.ceil(max_distance_m / DISTANCE_STEP_M) * DISTANCE_STEP_M
        z = depth_node(depth_m)
        key = self.key(earth, sampling, max_d)
        name = f"{key}/z{int(z):06d}.npy"
        with self._lock:
            if name in self._mem:
                self._mem.move_to_end(name)
                return self._mem[name]
            path = self.root / name
            tab: np.ndarray | None = None
            if path.exists():
                try:
                    tab = np.load(path)
                except (OSError, ValueError):
                    LOG.warning("unreadable Green's functions %s: computing again", path)
            if tab is None:
                dist = np.arange(0, max_d + DISTANCE_STEP_M / 2, DISTANCE_STEP_M)
                full = greens.compute(earth, z, dist, sampling.grid())
                tab = np.ascontiguousarray(full[:, :, : sampling.n_keep], dtype=np.float32)
                self.computed += 1
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix(f".{os.getpid()}.tmp")
                with open(tmp, "wb") as f:
                    np.save(f, tab)
                os.replace(tmp, path)
                LOG.info("Green's functions computed", extra={"key": key, "depth_m": z, "distances": len(dist)})
            self._mem[name] = tab
            while len(self._mem) > self.keep:
                self._mem.popitem(last=False)
            return tab

    def at(
        self, earth: greens.Earth, depth_m: float, distance_m: float, sampling: Sampling, max_distance_m: float
    ) -> np.ndarray:
        """(10, n_keep) for one station."""
        tab = self.table(earth, depth_m, sampling, max(max_distance_m, distance_m))
        return np.asarray(tab[min(distance_index(distance_m), tab.shape[0] - 1)], dtype=np.float64)
