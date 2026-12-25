"""Local magnitude from an amplitude, duration magnitude from a coda duration, and seismic energy from magnitude."""

from __future__ import annotations

import math

METHOD_ML = "ML-amax-v1"
METHOD_ML_DISTANCE = "ML-amax-distance-v1"
METHOD_ENERGY = "GR-1956"
METHOD_MD = "Md-coda-v1"


def station_magnitude(amax_um: float, constant: float) -> float:
    """ML at one station from its Amax in micrometres."""
    return math.log10(amax_um) + constant


def distance_term(r_km: float, a: float, b: float) -> float:
    """What a station's ML gains for its hypocentral distance: a·log10(R) + b·R."""
    return a * math.log10(r_km) + b * r_km


def energy_joules(ml: float) -> float:
    """Seismic energy from magnitude, Gutenberg and Richter (1956): log10 E[erg] = 11.8 + 1.5 M."""
    return float(10 ** (11.8 + 1.5 * ml) * 1e-7)


def duration_magnitude(tau_s: float, distance_km: float, a: float, b: float, c: float) -> float:
    """Md at one station from its coda duration: a + b·log10(τ) + c·Δ."""
    return a + b * math.log10(tau_s) + c * distance_km
