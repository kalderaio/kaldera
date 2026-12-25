"""From windows to detections: consecutive windows that are coherent, travel at the speed of sound and come from the
vent (within the tolerance) form one arrival. A short, strong arrival is an explosion; a long sustained one is
degassing. The onset, duration and peak come from the envelope of the beam over the arrival. The pressure is
reduced to 1 km from the vent (spherical spreading), so arrays at different distances compare."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta

import numpy as np
from scipy import signal

from .array import Array, Geometry, WindowResult, angle_diff, beam


@dataclass(frozen=True)
class Criteria:
    """Which windows count and how arrivals are told apart."""

    min_correlation: float = 0.6
    velocity_m_s: tuple[float, float] = (280.0, 450.0)
    baz_tolerance_deg: float = 10.0
    max_residual_s: float = 0.05
    gap_s: float = 20.0
    explosion_max_s: float = 30.0
    explosion_min_reduced_pa: float = 1.0
    degassing_min_s: float = 120.0


def passes(w: WindowResult, vent_baz: float, c: Criteria) -> bool:
    """Whether a window is an arrival from the vent."""
    e = w.est
    return (
        e is not None
        and e.correlation >= c.min_correlation
        and c.velocity_m_s[0] <= e.velocity_m_s <= c.velocity_m_s[1]
        and abs(angle_diff(e.baz_deg, vent_baz)) <= c.baz_tolerance_deg
        and e.residual_s <= c.max_residual_s
    )


@dataclass
class Group:
    """Consecutive passing windows."""

    windows: list[WindowResult] = field(default_factory=list)

    @property
    def start_s(self) -> float:
        """Start of the first window, seconds into the block."""
        return self.windows[0].offset_s

    @property
    def end_s(self) -> float:
        """End of the last window."""
        w = self.windows[-1]
        return w.offset_s + w.length_s


def groups(windows: list[WindowResult], vent_baz: float, c: Criteria) -> list[Group]:
    """Passing windows joined when the gap between them is at most gap_s."""
    out: list[Group] = []
    for w in windows:
        if not passes(w, vent_baz, c):
            continue
        if out and w.offset_s - (out[-1].windows[-1].offset_s + out[-1].windows[-1].length_s) <= c.gap_s:
            out[-1].windows.append(w)
        else:
            out.append(Group([w]))
    return out


@dataclass(frozen=True)
class Detection:
    """One arrival from the vent."""

    kind: str  # explosion | degassing
    onset: datetime
    duration_s: float
    baz_deg: float
    baz_dev_deg: float  # from the vent's azimuth
    velocity_m_s: float
    correlation: float
    peak_pa: float
    reduced_pa: float
    distance_km: float
    origin: datetime  # onset less the travel time from the vent


def describe(
    g: Group,
    filt: Array,
    rate: float,
    geo: Geometry,
    block_start: datetime,
    vent_baz: float,
    distance_km: float,
    c: Criteria,
) -> Detection | None:
    """The arrival a group is, or None when it is neither an explosion nor degassing."""
    ests = [w.est for w in g.windows if w.est is not None]
    sx = float(np.median([e.sx for e in ests]))
    sy = float(np.median([e.sy for e in ests]))
    lo, hi = round(g.start_s * rate), min(filt.shape[1], round(g.end_s * rate))
    b = beam(filt[:, lo:hi], rate, geo, sx, sy)
    env = np.abs(signal.hilbert(b))
    k = max(1, round(rate * 0.5))
    env = np.convolve(env, np.ones(k) / k, mode="same")
    peak_i = int(np.argmax(env))
    peak = float(np.abs(b).max())
    above = np.flatnonzero(env >= 0.25 * env[peak_i])
    first, last = int(above[0]), int(above[-1])
    duration = max(1.0 / rate, (last - first) / rate)
    bazs = np.array([e.baz_deg for e in ests])
    baz = (vent_baz + float(np.median([angle_diff(x, vent_baz) for x in bazs]))) % 360.0
    vel = float(np.median([e.velocity_m_s for e in ests]))
    reduced = peak * max(distance_km, 1e-3)
    if duration <= c.explosion_max_s and reduced >= c.explosion_min_reduced_pa:
        kind = "explosion"
    elif duration >= c.degassing_min_s:
        kind = "degassing"
    else:
        return None
    onset = block_start + timedelta(seconds=(lo + first) / rate)
    return Detection(
        kind=kind,
        onset=onset,
        duration_s=round(duration, 2),
        baz_deg=round(baz, 2),
        baz_dev_deg=round(angle_diff(baz, vent_baz), 2),
        velocity_m_s=round(vel, 1),
        correlation=round(max(e.correlation for e in ests), 3),
        peak_pa=round(peak, 4),
        reduced_pa=round(reduced, 3),
        distance_km=round(distance_km, 3),
        origin=onset - timedelta(seconds=distance_km * 1000 / max(vel, 1.0)),
    )


def open_at_end(gs: list[Group], block_s: float, c: Criteria) -> Group | None:
    """The last group when it may continue past the block (it ends within gap_s of the block's end)."""
    if gs and block_s - gs[-1].end_s <= c.gap_s:
        return gs[-1]
    return None


def acoustic_seismic_ratio(peak_pa: float, seismic: Array | None) -> tuple[float | None, float | None]:
    """(ASR in Pa per m/s, the seismic peak in µm/s) from the filtered seismic velocity over the arrival."""
    if seismic is None or not len(seismic):
        return None, None
    pv = float(np.abs(seismic).max())
    if pv <= 0 or not math.isfinite(pv):
        return None, None
    return round(peak_pa / pv, 1), round(pv * 1e6, 4)
