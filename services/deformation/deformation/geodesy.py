"""Coordinates: a local east/north plane around the volcano, and global (ECEF) positions to east/north/up."""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

M_PER_DEG_LAT = 110_574.0
M_PER_DEG_LON_EQ = 111_320.0
WGS84_A = 6_378_137.0
WGS84_F = 1 / 298.257223563
WGS84_E2 = WGS84_F * (2 - WGS84_F)


@dataclass(frozen=True)
class LonLat:
    """A geographic position in degrees."""

    lon: float
    lat: float


@dataclass(frozen=True)
class EN:
    """Metres east and north of an origin."""

    e: float
    n: float


def to_local(p: LonLat, origin: LonLat) -> EN:
    """Equirectangular projection around origin: exact to millimetres across a network tens of kilometres wide."""
    c = math.cos(math.radians(origin.lat))
    return EN((p.lon - origin.lon) * M_PER_DEG_LON_EQ * c, (p.lat - origin.lat) * M_PER_DEG_LAT)


def from_local(p: EN, origin: LonLat) -> LonLat:
    """The inverse of to_local."""
    c = math.cos(math.radians(origin.lat))
    return LonLat(origin.lon + p.e / (M_PER_DEG_LON_EQ * c), origin.lat + p.n / M_PER_DEG_LAT)


def distance(a: EN, b: EN) -> float:
    """Horizontal distance in metres."""
    return math.hypot(a.e - b.e, a.n - b.n)


def azimuth(a: EN, b: EN) -> float:
    """Azimuth from a to b, degrees clockwise from north, 0–360."""
    return (math.degrees(math.atan2(b.e - a.e, b.n - a.n)) + 360) % 360


def radial_tangential(ve: float, vn: float, at: EN, centre: EN) -> tuple[float, float]:
    """The radial (away from centre) and tangential (clockwise) parts of a horizontal vector at a point."""
    r = distance(at, centre)
    if r < 1e-6:
        return 0.0, 0.0
    ue, un = (at.e - centre.e) / r, (at.n - centre.n) / r
    return ve * ue + vn * un, ve * un - vn * ue


def geodetic_to_ecef(lon: float, lat: float, h: float) -> NDArray[np.float64]:
    """WGS84 ellipsoidal coordinates (degrees, metres) to ECEF metres."""
    lo, la = math.radians(lon), math.radians(lat)
    n = WGS84_A / math.sqrt(1 - WGS84_E2 * math.sin(la) ** 2)
    return np.array(
        [
            (n + h) * math.cos(la) * math.cos(lo),
            (n + h) * math.cos(la) * math.sin(lo),
            (n * (1 - WGS84_E2) + h) * math.sin(la),
        ]
    )


def ecef_to_geodetic(xyz: NDArray[np.float64]) -> tuple[float, float, float]:
    """ECEF metres to WGS84 longitude, latitude (degrees) and height (m), by Bowring's iteration."""
    x, y, z = (float(v) for v in xyz)
    lon = math.atan2(y, x)
    p = math.hypot(x, y)
    lat = math.atan2(z, p * (1 - WGS84_E2))
    h = 0.0
    for _ in range(8):
        n = WGS84_A / math.sqrt(1 - WGS84_E2 * math.sin(lat) ** 2)
        h = p / math.cos(lat) - n
        lat = math.atan2(z, p * (1 - WGS84_E2 * n / (n + h)))
    return math.degrees(lon), math.degrees(lat), h


def enu_rotation(lon: float, lat: float) -> NDArray[np.float64]:
    """The matrix that turns an ECEF difference into east, north and up at (lon, lat)."""
    lo, la = math.radians(lon), math.radians(lat)
    sl, cl, sp, cp = math.sin(lo), math.cos(lo), math.sin(la), math.cos(la)
    return np.array([[-sl, cl, 0.0], [-sp * cl, -sp * sl, cp], [cp * cl, cp * sl, sp]])


def ecef_to_enu(
    xyz: NDArray[np.float64], cov: NDArray[np.float64], ref: NDArray[np.float64]
) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """A position and its covariance (ECEF, m and m²) as east/north/up from ref, in mm and mm²."""
    lon, lat, _ = ecef_to_geodetic(ref)
    r = enu_rotation(lon, lat)
    return r @ (xyz - ref) * 1000.0, r @ cov @ r.T * 1e6
