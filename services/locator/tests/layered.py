"""First-arrival travel times in a flat 1-D layered model: the direct ray by shooting, and head waves along each
faster interface. Independent of NonLinLoc's grids, for synthetic picks."""

from __future__ import annotations

import itertools
import math

from locator.config import Model


def _velocity(model: Model, z: float, phase: str) -> float:
    la = model.layers[0]
    for cand in model.layers:
        if cand.top_km <= z + 1e-9:
            la = cand
    return la.vp_km_s if phase == "P" else la.vs_km_s


def _legs(model: Model, z1: float, z2: float, phase: str) -> list[tuple[float, float]]:
    """(thickness, velocity) of the layers between two depths."""
    lo, hi = min(z1, z2), max(z1, z2)
    cuts = [lo] + [la.top_km for la in model.layers if lo < la.top_km < hi] + [hi]
    return [(b - a, _velocity(model, (a + b) / 2, phase)) for a, b in itertools.pairwise(cuts) if b > a]


def _direct(legs: list[tuple[float, float]], x: float) -> float:
    if not legs:
        return 0.0
    if x < 1e-9:
        return sum(h / v for h, v in legs)
    vmax = max(v for _, v in legs)

    def offset(p: float) -> float:
        return sum(h * p * v / math.sqrt(1 - (p * v) ** 2) for h, v in legs)

    lo, hi = 0.0, (1 - 1e-12) / vmax
    for _ in range(200):
        mid = (lo + hi) / 2
        if offset(mid) < x:
            lo = mid
        else:
            hi = mid
    p = (lo + hi) / 2
    t = sum(h / (v * math.sqrt(1 - (p * v) ** 2)) for h, v in legs)
    return t + (x - offset(p)) * p  # the residual offset at the limiting slowness, negligible once converged


def travel_time(model: Model, phase: str, x_km: float, source_depth_km: float, receiver_depth_km: float) -> float:
    """The first arrival over horizontal distance x_km between a source and a receiver at depths (km, down)."""
    best = _direct(_legs(model, source_depth_km, receiver_depth_km, phase), x_km)
    deepest = max(source_depth_km, receiver_depth_km)
    for la in model.layers:
        if la.top_km <= deepest:
            continue
        vk = la.vp_km_s if phase == "P" else la.vs_km_s
        legs = _legs(model, source_depth_km, la.top_km, phase) + _legs(model, receiver_depth_km, la.top_km, phase)
        if any(v >= vk for _, v in legs):
            continue
        p = 1 / vk
        spread = sum(h * p * v / math.sqrt(1 - (p * v) ** 2) for h, v in legs)
        if spread > x_km:
            continue
        best = min(best, x_km * p + sum(h * math.sqrt(1 / v**2 - p**2) for h, v in legs))
    return best
