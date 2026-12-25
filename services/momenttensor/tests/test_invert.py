"""A synthetic event forward-modelled in a layered model with noise and station delays, inverted with the same
Green's functions: a double couple, a CLVD-rich and an isotropic-rich source are recovered."""

from __future__ import annotations

import time

import numpy as np
import pytest

from momenttensor import decompose
from momenttensor.bench import case
from momenttensor.invert import invert

M0 = 1e14
SHIFTS = (0, 2, -1, 0, 3, -2)  # samples of 0.4 s


def report(name: str, true: np.ndarray, got: np.ndarray, vr: float) -> tuple[float, decompose.Decomposition]:
    a, b = decompose.decompose(true), decompose.decompose(got)
    err = float(np.linalg.norm(got - true) / np.linalg.norm(true))
    print(
        f"\n{name}: |dM|/|M| {err:.3f}  VR {vr:.1f}%"
        f"\n  true ISO {a.iso:+.3f} CLVD {a.clvd:+.3f} DC {a.dc:.3f} Mw {a.mw:.3f} plane {a.plane1}"
        f"\n  got  ISO {b.iso:+.3f} CLVD {b.clvd:+.3f} DC {b.dc:.3f} Mw {b.mw:.3f} planes {b.plane1} {b.plane2}"
    )
    return err, b


@pytest.mark.parametrize("kind", ["double_couple", "deviatoric", "full"])
def test_double_couple_is_recovered(kind: str) -> None:
    true = decompose.double_couple(30, 60, -80, M0)
    c = case(true, shifts=SHIFTS)
    sol = invert(c.stations, kind, c.sampling.n_pre, 5)
    err, got = report(f"pure DC, {kind}", true, sol.m, sol.vr)
    assert err < 0.05
    assert sol.shifts == list(SHIFTS)
    assert got.dc > 0.95
    assert abs(got.mw - decompose.decompose(true).mw) < 0.03
    planes = [got.plane1, got.plane2]
    assert any(abs(p[0] - 30) < 3 and abs(p[1] - 60) < 3 and abs(p[2] + 80) < 3 for p in planes)
    assert sol.vr > 95
    assert all(v > 90 for v in sol.station_vr)
    assert sol.uncertainty and float(sol.uncertainty["mw"]) < 0.02  # type: ignore[arg-type]


def test_clvd_rich_source_is_recovered() -> None:
    true = 0.3 * decompose.double_couple(120, 45, 90, M0) + 0.9 * M0 * np.array([-0.5, -0.5, 1.0, 0, 0, 0])
    c = case(true, shifts=SHIFTS, seed=2)
    sol = invert(c.stations, "deviatoric", c.sampling.n_pre, 5)
    err, got = report("CLVD-rich, deviatoric", true, sol.m, sol.vr)
    want = decompose.decompose(true)
    assert err < 0.05
    assert abs(got.clvd - want.clvd) < 0.05 and abs(got.dc - want.dc) < 0.05
    assert sol.vr > 95


def test_isotropic_source_is_recovered_by_the_full_inversion() -> None:
    true = 0.5 * decompose.double_couple(200, 70, 10, M0) + 0.8 * M0 * np.array([1.0, 1, 1, 0, 0, 0])
    c = case(true, shifts=SHIFTS, seed=3)
    sol = invert(c.stations, "full", c.sampling.n_pre, 5)
    err, got = report("ISO-rich, full", true, sol.m, sol.vr)
    want = decompose.decompose(true)
    assert err < 0.05
    assert abs(got.iso - want.iso) < 0.05
    assert sol.vr > 95
    dev = invert(c.stations, "deviatoric", c.sampling.n_pre, 5)
    assert dev.vr < sol.vr - 5  # a deviatoric tensor cannot explain the volume change


def test_benchmark_one_inversion() -> None:
    c = case(decompose.double_couple(30, 60, -80, M0), shifts=SHIFTS)
    timings = {}
    for kind in ("deviatoric", "double_couple"):
        t0 = time.monotonic()
        invert(c.stations, kind, c.sampling.n_pre, 5)
        timings[kind] = time.monotonic() - t0
    print(
        f"\nbenchmark: Green's functions {c.greens_s:.2f} s for {len(c.stations)} distances,"
        f" {c.stations[0].data.shape[1]} samples x 3 components x {len(c.stations)} stations;"
        f" deviatoric inversion {timings['deviatoric']:.3f} s, double couple {timings['double_couple']:.3f} s"
    )
    assert c.greens_s < 60
    assert max(timings.values()) < 30
