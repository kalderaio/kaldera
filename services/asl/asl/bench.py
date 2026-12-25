"""Time one hour of a network at 1-minute steps on a square grid: amplitudes from raw 100 Hz velocity (band-pass,
integration and window RMS) and the grid search, on this machine."""

from __future__ import annotations

import time
from dataclasses import replace
from functools import partial
from typing import Any

import numpy as np

from .amplitude import Motion, motion_from_velocity, window_rms
from .geo import Array, GridNodes, StationPos, distances, make_grid
from .locate import locate, log_spreading
from .settings import Grid, Tuning
from .synth import SUMMIT, amplitudes, noise_trace, ring


def spreading(tune: Tuning, grid: GridNodes, net: list[StationPos]) -> Array:
    """The spreading terms of every node and station."""
    return log_spreading(distances(grid, net), tune.spreading, tune.attenuation_per_m)


def filtered(tune: Tuning, net: list[StationPos], traces: list[Array], rate: float) -> list[Motion]:
    """Band-passed velocity and displacement of every station."""
    return [motion_from_velocity(s.code, 0.0, rate, x, tune.band_hz) for s, x in zip(net, traces, strict=True)]


def rms(motions: list[Motion], rate: float, starts: Array) -> Array:
    """Every station's window amplitudes."""
    return np.stack([window_rms(m.velocity, 0.0, rate, starts, 60.0) for m in motions], axis=1)


def run(side: int = 100, stations: int = 8, hours: float = 1.0, rate: float = 100.0, repeat: int = 3) -> dict[str, Any]:
    """Best of repeat timings, in seconds."""
    spacing = 100.0
    tune = Tuning(
        "bench", enabled=True, grid=Grid(half_width_km=(side - 1) * spacing / 2000, spacing_m=spacing), summit=SUMMIT
    )
    net = ring(stations)
    tune = replace(tune, stations=tuple(s.code for s in net))
    seconds = hours * 3600
    starts = np.arange(0, seconds, 60.0)
    traces = [noise_trace(seconds + 60, rate, tune.band_hz, 1e-6, i) for i in range(stations)]
    best: dict[str, float] = {}

    def timed(name: str, fn: Any) -> Any:  # noqa: ANN401
        t0 = time.perf_counter()
        out = fn()
        best[name] = min(best.get(name, 1e9), time.perf_counter() - t0)
        return out

    for _ in range(repeat):
        grid = timed("grid", lambda: make_grid(tune, net, None))
        log_g = timed("spreading", partial(spreading, tune, grid, net))
        motions = timed("filter", partial(filtered, tune, net, traces, rate))
        timed("window_rms", partial(rms, motions, rate, starts))
        amps = np.stack(
            [amplitudes(tune, net, 500.0 * (k % 7), -300.0, 2500.0, 10.0, 0.05, k) for k in range(len(starts))]
        )
        timed("locate", partial(locate, amps, log_g, grid, np.ones(stations), 4))
    total = sum(best.values())
    return {
        "grid": f"{side}x{side}",
        "nodes": side * side,
        "stations": stations,
        "windows": len(starts),
        "rate_hz": rate,
        "seconds": {k: round(v, 4) for k, v in best.items()},
        "total_s": round(total, 4),
        "per_window_ms": round(1000 * best["locate"] / len(starts), 3),
    }
