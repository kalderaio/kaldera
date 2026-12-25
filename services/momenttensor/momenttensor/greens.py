"""Green's functions of a layered elastic half-space by discrete wavenumber integration.

The displacement at the free surface from a point source at depth is integrated over horizontal wavenumber
(Bouchon 1981) at complex frequency (Phinney's damping, undone in time). Each layer's up- and down-going P, SV and
SH waves are combined with generalized reflection and transmission matrices (Luco & Apsel 1983, Chen 1993), which
use only decaying exponentials and stay stable at any frequency and depth. The source is a jump in the
motion-stress vector at its depth; its azimuthal orders 0, 1 and 2 give the ten fundamental Green's functions of
Herrmann's convention:

    u_z = ZSS (Mxx-Myy)/2 cos2φ + ZSS Mxy sin2φ + ZDS (Mxz cosφ + Myz sinφ) + ZDD (2Mzz-Mxx-Myy)/6 + ZEP tr(M)/3
    u_r = the same with RSS, RDS, RDD, REP
    u_t = TSS ((Mxx-Myy)/2 sin2φ - Mxy cos2φ) + TDS (Mxz sinφ - Myz cosφ)

with x north, y east, z down, φ the azimuth from the source to the station, Z positive up, R away from the source
and T 90° clockwise from R (ObsPy's T). Units: m, s, kg/m³; a step in moment of 1 N·m gives metres.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.special import jv

COMPONENTS = ("ZSS", "ZDS", "ZDD", "ZEP", "RSS", "RDS", "RDD", "REP", "TSS", "TDS")
VERSION = "wki-v1"


@dataclass(frozen=True)
class Earth:
    """Layers from the free surface down; the last is the half-space. Velocities in m/s, density in kg/m³, Q of 0
    means no attenuation."""

    thickness_m: tuple[float, ...]
    vp: tuple[float, ...]
    vs: tuple[float, ...]
    rho: tuple[float, ...]
    qp: tuple[float, ...] = ()
    qs: tuple[float, ...] = ()

    def __post_init__(self) -> None:
        n = len(self.vp)
        if not n or not (len(self.vs) == len(self.rho) == n and len(self.thickness_m) in (n, n - 1)):
            raise ValueError("an earth model needs matching layer lists")
        if any(h <= 0 for h in self.thickness_m[: n - 1]):
            raise ValueError("layers above the half-space need a positive thickness")

    @property
    def layers(self) -> int:
        """How many layers, the half-space included."""
        return len(self.vp)

    def complex_velocities(self) -> tuple[np.ndarray, np.ndarray]:
        """Vp and Vs with attenuation as an imaginary part (constant Q)."""
        qp = np.asarray(self.qp or (0.0,) * self.layers, dtype=float)
        qs = np.asarray(self.qs or (0.0,) * self.layers, dtype=float)
        a = np.asarray(self.vp, dtype=complex) * np.where(qp > 0, 1 + 0.5j / np.where(qp > 0, qp, 1), 1)
        b = np.asarray(self.vs, dtype=complex) * np.where(qs > 0, 1 + 0.5j / np.where(qs > 0, qs, 1), 1)
        return a, b

    def at(self, z_m: float) -> int:
        """The index of the layer holding depth z (the lower one on an interface)."""
        top = 0.0
        for i in range(self.layers - 1):
            if z_m < top + self.thickness_m[i]:
                return i
            top += self.thickness_m[i]
        return self.layers - 1


@dataclass(frozen=True)
class Grid:
    """How the Green's functions are sampled and integrated."""

    dt: float
    nt: int
    t0: float = 0.0  # time of the first sample from the origin time (negative: samples before it)
    f_max: float = 0.0  # highest frequency computed (0: Nyquist); a cosine taper above 0.6 f_max
    stf_s: float = 0.0  # duration of the triangular moment-rate function; 0: a step in moment
    damping: float = 5.0  # sigma × the length of the series (Phinney's complex frequency)
    decay: float = 1e-4  # where the evanescent integrand is cut: exp(-k h) below this
    periodicity_m: float = 0.0  # Bouchon's source spacing; 0: from t_use and the fastest velocity
    t_use: float = 0.0  # how much of the series is used (0: all); later arrivals of the periodic sources are harmless


def _layer_matrices(
    k: np.ndarray, w: complex, a: complex, b: complex, rho: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """For one layer: P-SV and SH eigenvector matrices (columns down-going then up-going), and the vertical
    wavenumbers ν_α and ν_β."""
    mu = rho * b * b
    na = np.sqrt(k * k - (w / a) ** 2)
    nb = np.sqrt(k * k - (w / b) ** 2)
    g = k * k + nb * nb
    e = np.empty((k.size, 4, 4), dtype=complex)
    # rows: V (horizontal), U (vertical, down), Q (shear traction), P (normal traction)
    e[:, 0, 0], e[:, 1, 0], e[:, 2, 0], e[:, 3, 0] = k, -na, -2 * mu * k * na, mu * g
    e[:, 0, 1], e[:, 1, 1], e[:, 2, 1], e[:, 3, 1] = -nb, k, mu * g, -2 * mu * k * nb
    e[:, 0, 2], e[:, 1, 2], e[:, 2, 2], e[:, 3, 2] = k, na, 2 * mu * k * na, mu * g
    e[:, 0, 3], e[:, 1, 3], e[:, 2, 3], e[:, 3, 3] = nb, k, mu * g, 2 * mu * k * nb
    sh = np.empty((k.size, 2, 2), dtype=complex)
    sh[:, 0, 0], sh[:, 0, 1] = 1, 1
    sh[:, 1, 0], sh[:, 1, 1] = -mu * nb, mu * nb
    return e, sh, na, nb


def _diag(v: np.ndarray) -> np.ndarray:
    out = np.zeros((*v.shape, v.shape[-1]), dtype=complex)
    i = np.arange(v.shape[-1])
    out[..., i, i] = v
    return out


def _source_response(
    es: list[np.ndarray],
    lam: list[np.ndarray],
    src: int,
    surface: bool,
    s: np.ndarray,
    rec_up_m: float = 0.0,
) -> np.ndarray:
    """Displacement (the first half of the motion-stress vector) at the receiver for source jumps s.

    es: each layer's eigenvector matrix (nk, 2n, 2n), the source split into two layers src-1 (above) and src
    (below); lam: each layer's phase factors (nk, n) over its thickness (unused for the half-space). With surface
    False the medium is the source layer's whole space and the receiver sits rec_up_m above the source.
    s: (nk, 2n, m), m source vectors. Returns (nk, n, m).
    """
    n = es[0].shape[-1] // 2
    eye = np.eye(n, dtype=complex)
    sig = np.linalg.solve(es[src], s)
    sd, su = sig[:, :n], sig[:, n:]
    if not surface:
        lu = lam[src] if rec_up_m else np.ones_like(lam[src])
        u = -su
        return np.asarray(np.einsum("kij,kj,kjm->kim", es[src][:, :n, n:], lu, u))
    # Reflection of up-going waves from everything above the source (free surface included), and the
    # transmissions on the way up.
    e1 = es[0]
    r_fs = -np.linalg.solve(e1[:, n:, :n], e1[:, n:, n:])
    m = _diag(lam[0]) @ r_fs @ _diag(lam[0])
    trans = []
    for j in range(src - 1):
        f = np.linalg.solve(es[j + 1], es[j])
        t = np.linalg.inv(f[:, n:, :n] @ m + f[:, n:, n:])
        rp = (f[:, :n, :n] @ m + f[:, :n, n:]) @ t
        trans.append(t)
        lj = _diag(lam[j + 1])
        m = lj @ rp @ lj
    # Reflection of down-going waves from everything below.
    last = len(es) - 1
    nn = np.zeros_like(m)
    for j in range(last - 1, src - 1, -1):
        g = np.linalg.solve(es[j], es[j + 1])
        x = g[:, :n, :n] + g[:, :n, n:] @ nn
        rm = np.linalg.solve(x.transpose(0, 2, 1), (g[:, n:, :n] + g[:, n:, n:] @ nn).transpose(0, 2, 1))
        lj = _diag(lam[j])
        nn = lj @ rm.transpose(0, 2, 1) @ lj
    dplus = np.linalg.solve(eye - m @ nn, sd - m @ su)
    u = nn @ dplus - su
    u = lam[src - 1][:, :, None] * u
    for j in range(src - 2, -1, -1):
        u = lam[j][:, :, None] * (trans[j] @ u)
    d0 = r_fs @ u
    return np.asarray(e1[:, :n, :n] @ d0 + e1[:, :n, n:] @ u)


def _layers_with_source(earth: Earth, zs: float) -> tuple[list[float], int]:
    """Thicknesses with the source's layer split at zs (the last, the half-space, is inf), and the index of the
    layer just below the source."""
    th = [*earth.thickness_m[: earth.layers - 1], math.inf]
    i = earth.at(zs)
    top = sum(th[:i])
    above, below = zs - top, th[i] - (zs - top)
    return [*th[:i], above, below, *th[i + 1 :]], i + 1


def wavenumber_kernels(
    earth: Earth, zs: float, w: complex, k: np.ndarray, surface: bool = True, rec_up_m: float = 0.0
) -> np.ndarray:
    """The (U, V, W) wavenumber kernels of the six source types (SS, DS, DD, EP for P-SV; SS, DS for SH), each
    for a unit moment and before the Bessel transform: (nk, 3, 4), [:, 2, 2:] unused."""
    a, b = earth.complex_velocities()
    th, src = _layers_with_source(earth, zs)
    idx = [*range(earth.at(zs) + 1), *range(earth.at(zs), earth.layers)]
    psv, sh, lp, ls = [], [], [], []
    for j, li in enumerate(idx):
        e, h, na, nb = _layer_matrices(k, w, a[li], b[li], earth.rho[li])
        psv.append(e)
        sh.append(h)
        t = rec_up_m if not surface else th[j]
        if math.isinf(t):
            t = 0.0
        ea, eb = np.exp(-na * t), np.exp(-nb * t)
        lp.append(np.stack([ea, eb], axis=1))
        ls.append(eb[:, None])
    li = earth.at(zs)
    mu = earth.rho[li] * b[li] ** 2
    lam2mu = earth.rho[li] * a[li] ** 2
    lmb = lam2mu - 2 * mu
    nk = k.size
    s = np.zeros((nk, 4, 4), dtype=complex)
    s[:, 2, 0] = -k  # SS: (Mxx-Myy)/2 cos2φ + Mxy sin2φ
    s[:, 0, 1] = 1 / mu  # DS: Mxz cosφ + Myz sinφ
    s[:, 1, 2], s[:, 2, 2] = 2 / lam2mu, -k - 2 * lmb * k / lam2mu  # DD
    s[:, 1, 3], s[:, 2, 3] = 1 / lam2mu, 2 * mu * k / lam2mu  # EP
    ssh = np.zeros((nk, 2, 2), dtype=complex)
    ssh[:, 1, 0] = k
    ssh[:, 0, 1] = 1 / mu
    up = _source_response(psv, lp, src, surface, s / (2 * np.pi), rec_up_m)
    uh = _source_response(sh, ls, src, surface, ssh / (2 * np.pi), rec_up_m)
    out = np.zeros((nk, 3, 4), dtype=complex)
    out[:, 1, :] = up[:, 0, :]  # V
    out[:, 0, :] = up[:, 1, :]  # U (down)
    out[:, 2, :2] = uh[:, 0, :]
    return out


def _stf(w: np.ndarray, stf_s: float) -> np.ndarray:
    """Spectrum of a step in moment smoothed by a unit-area triangle of stf_s, starting at zero."""
    step: np.ndarray = 1 / (1j * w)
    if stf_s <= 0:
        return step
    half = stf_s / 2
    box = (1 - np.exp(-1j * w * half)) / (1j * w * half)
    smoothed: np.ndarray = step * box * box
    return smoothed


def compute(
    earth: Earth, zs_m: float, distances_m: np.ndarray, grid: Grid, surface: bool = True, rec_up_m: float = 0.0
) -> np.ndarray:
    """The ten Green's functions (COMPONENTS) at each distance: (n_distances, 10, nt), float64.

    With surface False: the source layer's whole space, the receiver rec_up_m above the source (for tests)."""
    r = np.maximum(np.asarray(distances_m, dtype=float), 1.0)
    nt, dt = grid.nt, grid.dt
    length = nt * dt
    sigma = grid.damping / length
    nf = nt // 2 + 1
    freqs = np.arange(nf) / length
    f_max = grid.f_max or freqs[-1]
    taper = np.where(freqs <= 0.6 * f_max, 1.0, 0.5 * (1 + np.cos(np.pi * (freqs - 0.6 * f_max) / (0.4 * f_max))))
    taper[freqs > f_max] = 0.0
    a, b = earth.complex_velocities()
    vmax = float(np.max(np.abs(a)))
    vmin = float(np.min(np.abs(b)))
    period = grid.periodicity_m or (float(r.max()) + 1.2 * vmax * (grid.t_use or length))
    dk = 2 * np.pi / period
    depth = max(zs_m if surface else rec_up_m, 50.0)
    k_extra = -math.log(grid.decay) / depth
    k_all = dk * np.arange(1, int((2 * np.pi * f_max * 1.15 / vmin + k_extra) / dk) + 2)
    kr = np.outer(k_all, r)
    j0, j1, j2 = jv(0, kr), jv(1, kr), jv(2, kr)
    j1p = (j0 - j2) / 2
    j2p = j1 - 2 * j2 / kr
    inv_kr = 1 / kr
    spec = np.zeros((nf, r.size, 10), dtype=complex)
    for i, f in enumerate(freqs):
        if taper[i] == 0:
            continue
        w = 2 * np.pi * f - 1j * sigma
        kmax = 2 * np.pi * f * 1.15 / vmin + k_extra
        n = int(np.searchsorted(k_all, kmax)) + 1
        k = k_all[:n]
        ker = wavenumber_kernels(earth, zs_m, w, k, surface, rec_up_m) * (k * dk)[:, None, None]
        u, v, wsh = ker[:, 0, :], ker[:, 1, :], ker[:, 2, :]
        a0, a1, a2, a1p, a2p, ikr = j0[:n], j1[:n], j2[:n], j1p[:n], j2p[:n], inv_kr[:n]
        z = np.stack([u[:, 0] @ a2, u[:, 1] @ a1, u[:, 2] @ a0, u[:, 3] @ a0], axis=-1)
        rr = np.stack(
            [
                v[:, 0] @ a2p - 2 * (wsh[:, 0] @ (a2 * ikr)),
                v[:, 1] @ a1p + wsh[:, 1] @ (a1 * ikr),
                -(v[:, 2] @ a1),
                -(v[:, 3] @ a1),
            ],
            axis=-1,
        )
        tt = np.stack(
            [wsh[:, 0] @ a2p - 2 * (v[:, 0] @ (a2 * ikr)), -(v[:, 1] @ (a1 * ikr)) - wsh[:, 1] @ a1p], axis=-1
        )
        src = _stf(np.array([w]), grid.stf_s)[0] * np.exp(1j * w * grid.t0) * taper[i]
        spec[i, :, 0:4] = -z * src  # Z up
        spec[i, :, 4:8] = rr * src
        spec[i, :, 8:10] = tt * src
    series = np.fft.irfft(spec, n=nt, axis=0) / dt
    series *= np.exp(sigma * np.arange(nt) * dt)[:, None, None]
    return np.ascontiguousarray(series.transpose(1, 2, 0))


def combine(g: np.ndarray, m_ned: np.ndarray, azimuth_deg: float) -> np.ndarray:
    """Z, R, T displacement (3, nt) for a moment tensor (Mxx, Myy, Mzz, Mxy, Mxz, Myz) from the ten Green's
    functions g (10, nt) at a station's azimuth."""
    return np.asarray(np.tensordot(design(azimuth_deg), g, axes=([2], [0])).transpose(0, 2, 1) @ m_ned)


def design(azimuth_deg: float) -> np.ndarray:
    """(3 components, 6 tensor elements, 10 Green's functions): the weights that turn Green's functions into
    each component's response to each of Mxx, Myy, Mzz, Mxy, Mxz, Myz."""
    p = math.radians(azimuth_deg)
    c1, s1, c2, s2 = math.cos(p), math.sin(p), math.cos(2 * p), math.sin(2 * p)
    w = np.zeros((3, 6, 10))
    for comp, off in ((0, 0), (1, 4)):
        ss, ds, dd, ep = off, off + 1, off + 2, off + 3
        w[comp, 0, [ss, dd, ep]] = (c2 / 2, -1 / 6, 1 / 3)
        w[comp, 1, [ss, dd, ep]] = (-c2 / 2, -1 / 6, 1 / 3)
        w[comp, 2, [dd, ep]] = (1 / 3, 1 / 3)
        w[comp, 3, ss] = s2
        w[comp, 4, ds] = c1
        w[comp, 5, ds] = s1
    w[2, 0, 8], w[2, 1, 8], w[2, 3, 8] = s2 / 2, -s2 / 2, -c2
    w[2, 4, 9], w[2, 5, 9] = s1, -c1
    return w
