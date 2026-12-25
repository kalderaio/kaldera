"""Moment tensor algebra: double couples from strike, dip and rake, the ISO/CLVD/DC decomposition of Vavryčuk
(2015), the best double couple's nodal planes, the P, T and N axes, M0 and Mw.

Tensors are (Mxx, Myy, Mzz, Mxy, Mxz, Myz) with x north, y east, z down (Aki & Richards), in N·m.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


def matrix(m: np.ndarray) -> np.ndarray:
    """The 3x3 tensor."""
    xx, yy, zz, xy, xz, yz = (float(v) for v in m)
    return np.array([[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]])


def vector(mm: np.ndarray) -> np.ndarray:
    """The six elements of a 3x3 tensor."""
    return np.array([mm[0, 0], mm[1, 1], mm[2, 2], mm[0, 1], mm[0, 2], mm[1, 2]])


def to_use(m: np.ndarray) -> np.ndarray:
    """(Mrr, Mtt, Mpp, Mrt, Mrp, Mtp): r up, t south, p east (GCMT)."""
    xx, yy, zz, xy, xz, yz = m
    return np.array([zz, xx, yy, xz, -yz, -xy])


def from_use(m: np.ndarray) -> np.ndarray:
    """The inverse of to_use."""
    rr, tt, pp, rt, rp, tp = m
    return np.array([tt, pp, rr, -tp, rt, -rp])


def double_couple(strike: float, dip: float, rake: float, m0: float = 1.0) -> np.ndarray:
    """A double couple's tensor (Aki & Richards 4.88)."""
    n, d = fault_vectors(strike, dip, rake)
    return vector(m0 * (np.outer(d, n) + np.outer(n, d)))


def fault_vectors(strike: float, dip: float, rake: float) -> tuple[np.ndarray, np.ndarray]:
    """The fault normal (pointing up into the hanging wall) and the slip vector, north-east-down."""
    s, d, r = math.radians(strike), math.radians(dip), math.radians(rake)
    n = np.array([-math.sin(d) * math.sin(s), math.sin(d) * math.cos(s), -math.cos(d)])
    u = np.array(
        [
            math.cos(r) * math.cos(s) + math.cos(d) * math.sin(r) * math.sin(s),
            math.cos(r) * math.sin(s) - math.cos(d) * math.sin(r) * math.cos(s),
            -math.sin(r) * math.sin(d),
        ]
    )
    return n, u


def double_couples(strikes: np.ndarray, dips: np.ndarray, rakes: np.ndarray) -> np.ndarray:
    """Unit double couples for every combination of the given angles (degrees): (n, 6)."""
    s, d, r = (np.radians(a).ravel() for a in np.meshgrid(strikes, dips, rakes, indexing="ij"))
    n = np.stack([-np.sin(d) * np.sin(s), np.sin(d) * np.cos(s), -np.cos(d)], axis=1)
    u = np.stack(
        [
            np.cos(r) * np.cos(s) + np.cos(d) * np.sin(r) * np.sin(s),
            np.cos(r) * np.sin(s) - np.cos(d) * np.sin(r) * np.cos(s),
            -np.sin(r) * np.sin(d),
        ],
        axis=1,
    )
    return np.stack(
        [2 * u[:, 0] * n[:, 0], 2 * u[:, 1] * n[:, 1], 2 * u[:, 2] * n[:, 2]]
        + [u[:, i] * n[:, j] + u[:, j] * n[:, i] for i, j in ((0, 1), (0, 2), (1, 2))],
        axis=1,
    )


def plane(normal: np.ndarray, slip: np.ndarray) -> tuple[float, float, float]:
    """Strike, dip and rake (degrees) of the plane with this normal and slip."""
    n, u = np.asarray(normal, float), np.asarray(slip, float)
    if n[2] > 0:
        n, u = -n, -u
    dip = math.degrees(math.acos(max(-1.0, min(1.0, -n[2]))))
    sd = math.sin(math.radians(dip))
    if sd < 1e-9:
        strike = 0.0
        rake = math.degrees(math.atan2(-u[1], u[0]))
    else:
        strike = math.degrees(math.atan2(-n[0], n[1]))
        s = math.radians(strike)
        rake = math.degrees(math.atan2(-u[2] / sd, u[0] * math.cos(s) + u[1] * math.sin(s)))
    return round(strike % 360.0, 2), round(dip, 2), round(rake, 2)


def axis(v: np.ndarray, length: float) -> dict[str, float]:
    """Trend and plunge (degrees, plunging down) of a principal axis, with its eigenvalue."""
    x = np.asarray(v, float)
    if x[2] < 0:
        x = -x
    plunge = math.degrees(math.asin(max(-1.0, min(1.0, x[2] / np.linalg.norm(x)))))
    trend = math.degrees(math.atan2(x[1], x[0])) % 360.0
    return {"trend": round(trend, 2), "plunge": round(plunge, 2), "length": float(length)}


def mw(m0: float) -> float:
    """Moment magnitude from M0 in N·m (Hanks & Kanamori; IASPEI's 9.1)."""
    return (math.log10(m0) - 9.1) / 1.5 if m0 > 0 else float("nan")


@dataclass(frozen=True)
class Decomposition:
    """What a moment tensor is made of."""

    m0: float  # Vavryčuk's M = |M_ISO| + |M_CLVD| + M_DC, N·m
    iso: float
    clvd: float
    dc: float
    plane1: tuple[float, float, float]
    plane2: tuple[float, float, float]
    p: dict[str, float]
    t: dict[str, float]
    n: dict[str, float]

    @property
    def mw(self) -> float:
        """Moment magnitude."""
        return mw(self.m0)


def decompose(m: np.ndarray) -> Decomposition:
    """Vavryčuk (2015): eigenvalues M1 ≥ M2 ≥ M3, M_ISO = tr/3, M_CLVD = 2/3 (M1* + M3* - 2 M2*),
    M_DC = (M1* - M3* - |M1* + M3* - 2 M2*|) / 2 with Mi* the deviatoric eigenvalues; signed fractions of
    M = |M_ISO| + |M_CLVD| + M_DC."""
    mm = matrix(m)
    vals, vecs = np.linalg.eigh(mm)
    order = np.argsort(vals)[::-1]
    vals, vecs = vals[order], vecs[:, order]
    iso = float(vals.sum() / 3)
    d1, d2, d3 = vals - iso
    clvd = 2 / 3 * (d1 + d3 - 2 * d2)
    dc = 0.5 * (d1 - d3 - abs(d1 + d3 - 2 * d2))
    total = abs(iso) + abs(clvd) + dc
    if total <= 0:
        raise ValueError("a zero moment tensor")
    t_ax, n_ax, p_ax = vecs[:, 0], vecs[:, 1], vecs[:, 2]
    n1 = (t_ax + p_ax) / math.sqrt(2)
    u1 = (t_ax - p_ax) / math.sqrt(2)
    return Decomposition(
        m0=total,
        iso=iso / total,
        clvd=clvd / total,
        dc=dc / total,
        plane1=plane(n1, u1),
        plane2=plane(u1, n1),
        p=axis(p_ax, float(vals[2])),
        t=axis(t_ax, float(vals[0])),
        n=axis(n_ax, float(vals[1])),
    )
