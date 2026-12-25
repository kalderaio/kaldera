"""Waveform inversion for the moment tensor: linear least squares for a full or deviatoric tensor, a grid search
over strike, dip and rake for a double couple, each with a per-station time shift; variance reduction per station
and overall, and a jackknife over stations for the uncertainty."""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from . import decompose
from .greens import design

KINDS = ("full", "deviatoric", "double_couple")
_DEV = np.array(
    [[1, 0, 0, 0, 0], [0, 1, 0, 0, 0], [-1, -1, 0, 0, 0], [0, 0, 1, 0, 0], [0, 0, 0, 1, 0], [0, 0, 0, 0, 1]],
    dtype=float,
)


@dataclass
class Station:
    """One station's data and Green's functions on the same sampling.

    data: (3, nw) Z, R, T displacement from the origin time; a component that is missing is all NaN.
    greens: (10, ng) the Green's functions at its distance, starting n_pre samples before the origin time.
    """

    sid: str
    distance_m: float
    azimuth_deg: float
    data: np.ndarray
    greens: np.ndarray
    weight: float = 1.0
    response: np.ndarray = field(init=False, repr=False)  # (3, 6, ng)

    def __post_init__(self) -> None:
        self.response = np.einsum("cjg,gt->cjt", design(self.azimuth_deg), self.greens)

    @property
    def present(self) -> np.ndarray:
        """Which of Z, R, T have data."""
        return ~np.isnan(self.data).any(axis=1)

    @property
    def components(self) -> str:
        """The components used, e.g. "ZRT"."""
        return "".join(c for c, ok in zip("ZRT", self.present, strict=True) if ok)

    def columns(self, shift: int, n_pre: int) -> np.ndarray:
        """(3, nw, 6): each tensor element's synthetic, delayed by shift samples."""
        nw = self.data.shape[1]
        start = n_pre - shift
        return np.asarray(self.response[:, :, start : start + nw].transpose(0, 2, 1))


@dataclass
class Solution:
    """The inversion's result."""

    kind: str
    m: np.ndarray  # (Mxx, Myy, Mzz, Mxy, Mxz, Myz), N·m
    shifts: list[int]
    station_vr: list[float]
    vr: float
    misfit: float
    synthetics: list[np.ndarray]
    uncertainty: dict[str, object] = field(default_factory=dict)


def _normal(stations: list[Station], shifts: list[int], n_pre: int) -> tuple[np.ndarray, np.ndarray, float]:
    a = np.zeros((6, 6))
    b = np.zeros(6)
    dd = 0.0
    for st, s in zip(stations, shifts, strict=True):
        g = st.columns(s, n_pre)
        for c in np.flatnonzero(st.present):
            a += st.weight * g[c].T @ g[c]
            b += st.weight * g[c].T @ st.data[c]
            dd += st.weight * float(st.data[c] @ st.data[c])
    return a, b, dd


def _grid_dc(a: np.ndarray, b: np.ndarray, centre: tuple[float, float, float] | None = None) -> np.ndarray:
    if centre is None:
        mech = decompose.double_couples(np.arange(0, 360, 10.0), np.arange(5, 91, 5.0), np.arange(-180, 180, 10.0))
    else:
        s, d, r = centre
        mech = decompose.double_couples(
            np.arange(s - 10, s + 10.1, 2.0),
            np.clip(np.arange(d - 10, d + 10.1, 2.0), 1, 90),
            np.arange(r - 10, r + 10.1, 2.0),
        )
    proj = mech @ b
    quad = np.einsum("ni,ij,nj->n", mech, a, mech)
    gain = np.where(proj > 0, proj * proj / np.maximum(quad, 1e-300), -np.inf)
    i = int(np.argmax(gain))
    return np.asarray(mech[i] * proj[i] / quad[i])


def solve(kind: str, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """The tensor that best fits the normal equations under the constraint."""
    if kind == "full":
        return np.asarray(np.linalg.lstsq(a, b, rcond=1e-10)[0])
    if kind == "deviatoric":
        q = np.linalg.lstsq(_DEV.T @ a @ _DEV, _DEV.T @ b, rcond=1e-10)[0]
        return np.asarray(_DEV @ q)
    m = _grid_dc(a, b)
    best = decompose.decompose(m).plane1
    for _ in range(2):
        m = _grid_dc(a, b, best)
        best = decompose.decompose(m).plane1
    return m


def _projection_shift(st: Station, n_pre: int, max_shift: int, kind: str) -> int:
    """The shift at which the station's data are best explained by any tensor (of the kind's span)."""
    best, best_fit = 0, -np.inf
    pres = np.flatnonzero(st.present)
    d = np.concatenate([st.data[c] for c in pres])
    for s in range(-max_shift, max_shift + 1):
        g = np.concatenate([st.columns(s, n_pre)[c] for c in pres])
        if kind != "full":
            g = g @ _DEV
        coef, *_ = np.linalg.lstsq(g, d, rcond=1e-10)
        fit = float(d @ (g @ coef))
        if fit > best_fit:
            best, best_fit = s, fit
    return best


def _best_shift(st: Station, m: np.ndarray, n_pre: int, max_shift: int) -> int:
    best, best_r = 0, np.inf
    pres = np.flatnonzero(st.present)
    for s in range(-max_shift, max_shift + 1):
        syn = st.columns(s, n_pre) @ m
        r = float(sum(np.sum((st.data[c] - syn[c]) ** 2) for c in pres))
        if r < best_r - 1e-30:
            best, best_r = s, r
    return best


def fit(
    stations: list[Station], m: np.ndarray, shifts: list[int], n_pre: int
) -> tuple[list[float], float, list[np.ndarray]]:
    """Per-station and overall variance reduction (percent), and the synthetics."""
    vrs, syns = [], []
    num = den = 0.0
    for st, s in zip(stations, shifts, strict=True):
        syn = st.columns(s, n_pre) @ m
        pres = np.flatnonzero(st.present)
        r = sum(float(np.sum((st.data[c] - syn[c]) ** 2)) for c in pres)
        d = sum(float(np.sum(st.data[c] ** 2)) for c in pres)
        vrs.append(100 * (1 - r / d) if d > 0 else float("nan"))
        num += st.weight * r
        den += st.weight * d
        syns.append(syn)
    return vrs, (100 * (1 - num / den) if den > 0 else float("nan")), syns


def invert(
    stations: list[Station], kind: str, n_pre: int, max_shift: int, iterations: int = 6, jackknife: bool = True
) -> Solution:
    """Invert with time shifts of at most max_shift samples each way."""
    if kind not in KINDS:
        raise ValueError(f"inversion type {kind!r}")
    if not stations:
        raise ValueError("no stations")
    shifts = [_projection_shift(st, n_pre, max_shift, kind) for st in stations]
    m = np.zeros(6)
    for _ in range(iterations):
        a, b, _dd = _normal(stations, shifts, n_pre)
        m = solve(kind, a, b)
        new = [_best_shift(st, m, n_pre, max_shift) for st in stations]
        if new == shifts:
            break
        shifts = new
    a, b, _dd = _normal(stations, shifts, n_pre)
    m = solve(kind, a, b)
    vrs, vr, syns = fit(stations, m, shifts, n_pre)
    out = Solution(kind, m, shifts, vrs, vr, max(0.0, 1 - vr / 100), syns)
    if jackknife and len(stations) >= 4:
        out.uncertainty = _jackknife(stations, shifts, n_pre, kind)
    return out


def _jackknife(stations: list[Station], shifts: list[int], n_pre: int, kind: str) -> dict[str, object]:
    n = len(stations)
    ms, mws, dcs = [], [], []
    for i in range(n):
        keep = [j for j in range(n) if j != i]
        a, b, _ = _normal([stations[j] for j in keep], [shifts[j] for j in keep], n_pre)
        m = solve(kind, a, b)
        try:
            d = decompose.decompose(m)
        except ValueError:
            continue
        ms.append(m)
        mws.append(d.mw)
        dcs.append(d.dc)
    if len(ms) < 3:
        return {}
    k = len(ms)

    def spread(x: np.ndarray) -> np.ndarray:
        return np.asarray(np.sqrt((k - 1) / k * np.sum((x - x.mean(axis=0)) ** 2, axis=0)))

    return {
        "components": spread(np.array(ms)),
        "mw": float(spread(np.array(mws))),
        "dc": float(spread(np.array(dcs))),
    }
