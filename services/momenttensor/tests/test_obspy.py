"""The nodal planes and axes checked against ObsPy's beachball code, and records with gaps."""

from __future__ import annotations

from datetime import timedelta

import numpy as np
import pytest
from conftest import ORIGIN_TIME, FakeSource, metas, tune
from obspy import UTCDateTime
from obspy.imaging.beachball import MomentTensor, aux_plane, mt2axes, mt2plane

from momenttensor import decompose as d
from momenttensor.library import Library, Sampling
from momenttensor.waves import prepare

RNG = np.random.default_rng(11)
PLANES = [(float(RNG.uniform(0, 360)), float(RNG.uniform(5, 85)), float(RNG.uniform(-175, 175))) for _ in range(25)]


def tensor(plane: tuple[float, float, float]) -> np.ndarray:
    return d.double_couple(*plane, m0=1.0)


@pytest.mark.parametrize("plane", PLANES)
def test_nodal_planes(plane: tuple[float, float, float]) -> None:
    ours = d.decompose(tensor(plane))
    np1 = mt2plane(MomentTensor(d.to_use(tensor(plane)), 0))
    theirs = (np1.strike, np1.dip, np1.rake)
    for want in (theirs, aux_plane(*theirs)):  # the same tensor from either code's planes, in either order
        assert np.allclose(tensor(want), tensor(plane), atol=1e-3)
        assert min(float(np.abs(tensor(want) - tensor(p)).max()) for p in (ours.plane1, ours.plane2)) < 1e-3
    dips = sorted((ours.plane1[1], ours.plane2[1]))
    assert dips == pytest.approx(sorted((np1.dip, aux_plane(*theirs)[1])), abs=0.05)


@pytest.mark.parametrize("seed", range(10))
def test_principal_axes_of_a_full_tensor(seed: int) -> None:
    m = np.random.default_rng(seed).normal(0, 1, 6)
    ours = d.decompose(m)
    t, n, p = mt2axes(MomentTensor(d.to_use(m), 0))
    for a, b in ((ours.t, t), (ours.n, n), (ours.p, p)):
        assert a["length"] == pytest.approx(b.val, abs=1e-6)
        assert a["plunge"] == pytest.approx(b.dip, abs=0.05)
        assert abs((a["trend"] - b.strike + 180) % 360 - 180) < 0.1


def test_gaps_in_the_records(library: Library) -> None:
    src = FakeSource(library, tune())
    meta = metas()[0]
    start = ORIGIN_TIME - timedelta(seconds=120)
    st = src.waveforms(meta, "HH?", start, ORIGIN_TIME + timedelta(seconds=tune().window_s + 120))
    for tr in st:
        tr.data = tr.data + 3e4  # a digitizer's offset, much larger than the signal
    inv = src.inventory(meta, "HH?", start)
    dt = Sampling.for_band(tune().band_hz, tune().window_s).dt

    def run(gap: tuple[float, float] | None) -> np.ndarray:
        t = UTCDateTime(ORIGIN_TIME)
        cut = st if gap is None else st.slice(None, t + gap[0]) + st.slice(t + gap[1], None)
        return prepare(cut, inv, ORIGIN_TIME, 30.0, tune().band_hz, dt, tune().window_s)[0]

    whole = run(None)
    assert np.abs(run((-60.0, -58.0)) - whole).max() < 0.02 * np.abs(whole).max()
    with pytest.raises(ValueError, match="gap"):
        run((5.0, 6.0))
