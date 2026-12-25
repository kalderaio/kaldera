"""A synthetic event in a layered model: forward-modelled data with noise, then inverted. Used by the benchmark
command and the tests."""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

import numpy as np

from . import decompose, greens
from .invert import Solution, Station, invert
from .library import Sampling
from .settings import Layer, VelocityModel
from .waves import bandpass

MODEL = VelocityModel("bench", (Layer(-1.0, 2.5, 1.8), Layer(1.0, 4.0, 1.75), Layer(5.0, 6.0, 1.73)))
DISTANCES_KM = (5.0, 9.0, 13.0, 17.0, 22.0, 27.0)
AZIMUTHS = (10.0, 75.0, 140.0, 200.0, 260.0, 320.0)


@dataclass
class Case:
    """Stations with Green's functions and noisy synthetic data for a known tensor."""

    m: np.ndarray
    stations: list[Station]
    sampling: Sampling
    greens_s: float


def case(
    m: np.ndarray,
    depth_km: float = 4.0,
    band_hz: tuple[float, float] = (0.1, 0.5),
    window_s: float = 40.0,
    noise: float = 0.05,
    shifts: tuple[int, ...] = (),
    seed: int = 1,
) -> Case:
    """Data for tensor m (N·m) at the stations of DISTANCES_KM and AZIMUTHS; noise relative to each station's
    peak; shifts in samples delay the data."""
    samp = Sampling.for_band(band_hz, window_s)
    earth = MODEL.earth(1.0)
    t0 = time.monotonic()
    dist = np.array(DISTANCES_KM) * 1000
    g = greens.compute(earth, depth_km * 1000, dist, samp.grid())[:, :, : samp.n_keep]
    took = time.monotonic() - t0
    g = bandpass(g, band_hz, samp.dt)
    rng = np.random.default_rng(seed)
    nw = round(window_s / samp.dt)
    out = []
    for i, (d, az) in enumerate(zip(dist, AZIMUTHS, strict=True)):
        s = shifts[i] if shifts else 0
        resp = np.einsum("cjg,gt->cjt", greens.design(az), g[i])
        clean = resp[:, :, samp.n_pre - s : samp.n_pre - s + nw].transpose(0, 2, 1) @ m
        n = bandpass(rng.normal(size=clean.shape), band_hz, samp.dt)
        n *= noise * np.abs(clean).max() / np.abs(n).max()
        out.append(Station(f"FDSN:XX_S{i:02d}__H_H", float(d), az, clean + n, g[i]))
    return Case(m, out, samp, took)


def run(kind: str = "deviatoric", repeat: int = 3) -> dict[str, Any]:
    """Time the Green's functions and one inversion of a double couple, on this machine."""
    c = case(decompose.double_couple(30, 60, -80, 1e14))
    best = float("inf")
    sol: Solution | None = None
    for _ in range(repeat):
        t0 = time.monotonic()
        sol = invert(c.stations, kind, c.sampling.n_pre, round(2 / c.sampling.dt))
        best = min(best, time.monotonic() - t0)
    assert sol is not None
    d = decompose.decompose(sol.m)
    return {
        "stations": len(c.stations),
        "samples_per_trace": int(c.stations[0].data.shape[1]),
        "greens_functions_s": round(c.greens_s, 3),
        "inversion_s": round(best, 4),
        "inversion_type": kind,
        "variance_reduction": round(sol.vr, 2),
        "mw": round(d.mw, 3),
        "double_couple": round(d.dc, 3),
    }
