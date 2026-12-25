"""Positions on a local flat earth around the summit: fine within the few tens of km of a volcano network."""

from __future__ import annotations

import math
from dataclasses import dataclass

KM_PER_DEG = 111.195


@dataclass(frozen=True)
class Station:
    """A station: degrees, and metres above sea level."""

    code: str  # NET_STA
    latitude: float
    longitude: float
    elevation_m: float


@dataclass(frozen=True)
class Frame:
    """A local east-north-up frame in km, its origin at a reference point (the summit) at sea level."""

    latitude: float
    longitude: float

    def to_local(self, latitude: float, longitude: float, elevation_m: float) -> tuple[float, float, float]:
        """East, north (km from the reference) and up (km above sea level)."""
        east = (longitude - self.longitude) * KM_PER_DEG * math.cos(math.radians(self.latitude))
        north = (latitude - self.latitude) * KM_PER_DEG
        return east, north, elevation_m / 1000

    def to_geo(self, east: float, north: float) -> tuple[float, float]:
        """Latitude and longitude of a local point."""
        lat = self.latitude + north / KM_PER_DEG
        lon = self.longitude + east / (KM_PER_DEG * math.cos(math.radians(self.latitude)))
        return lat, lon


def azimuth_deg(dx: float, dy: float) -> float:
    """Azimuth from north, clockwise, of a horizontal vector (east dx, north dy)."""
    return math.degrees(math.atan2(dx, dy)) % 360


def azimuthal_gap(azimuths: list[float]) -> float:
    """The largest gap between station azimuths seen from the epicentre, in degrees."""
    if len(azimuths) < 2:
        return 360.0
    a = sorted(azimuths)
    gaps = [a[i + 1] - a[i] for i in range(len(a) - 1)] + [360 - a[-1] + a[0]]
    return max(gaps)
