"""Synthetic networks and sources with known positions, for the benchmark and the tests."""

from __future__ import annotations

import math

import numpy as np

from .amplitude import bandpass
from .geo import Array, StationPos, to_geo
from .settings import Summit, Tuning

SUMMIT = Summit(-7.5407, 100.4457, 2930.0)


def ring(count: int, radius_m: float = 4000.0, summit: Summit = SUMMIT, seed: int = 3) -> list[StationPos]:
    """Stations around the summit at irregular azimuths and distances, lower the farther out."""
    rng = np.random.default_rng(seed)
    out = []
    for i in range(count):
        az = 2 * math.pi * i / count + rng.uniform(-0.3, 0.3)
        r = radius_m * rng.uniform(0.6, 1.3)
        e, n = r * math.sin(az), r * math.cos(az)
        lat, lon = to_geo(e, n, summit)
        out.append(StationPos(f"XX.S{i:02d}", lat, lon, summit.elevation_m - 0.15 * r, e, n))
    return out


def amplitudes(
    tune: Tuning, stations: list[StationPos], e: float, n: float, z: float, a0: float, noise: float = 0.0, seed: int = 1
) -> Array:
    """The model's amplitudes at the stations from a source at (e, n, z), with log-normal noise."""
    rng = np.random.default_rng(seed)
    out = []
    for s in stations:
        r = max(1.0, math.sqrt((e - s.e) ** 2 + (n - s.n) ** 2 + (z - s.elevation_m) ** 2))
        a = a0 * tune.site(s.code) * math.exp(-tune.attenuation_per_m * r) / (r / 1000.0) ** tune.spreading
        out.append(a * math.exp(rng.normal(0, noise)) if noise else a)
    return np.array(out)


def noise_trace(seconds: float, rate: float, band: tuple[float, float], rms: float, seed: int) -> Array:
    """Band-limited Gaussian noise with the given RMS."""
    rng = np.random.default_rng(seed)
    x = bandpass(rng.normal(0, 1, int(seconds * rate)), rate, band)
    return np.asarray(x * (rms / float(np.sqrt(np.mean(x * x)))), dtype=np.float64)
