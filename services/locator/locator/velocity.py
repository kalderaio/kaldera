"""Velocity models: travel time from a distance."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Homogeneous:
    """A homogeneous half-space."""

    vp_km_s: float
    vp_vs: float = 1.73

    def speed(self, phase: str) -> float:
        """The phase's velocity, km/s."""
        return self.vp_km_s if phase == "P" else self.vp_km_s / self.vp_vs

    def travel_time(self, phase: str, distance_km: np.ndarray) -> np.ndarray:
        """Seconds from source to station over a straight path."""
        return np.asarray(distance_km / self.speed(phase))

    def name(self) -> str:
        """A short description, recorded as the origin's earth model."""
        return f"homogeneous vp {self.vp_km_s:g} km/s, vp/vs {self.vp_vs:g}"
