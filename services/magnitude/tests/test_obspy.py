"""The amplitudes checked against ObsPy and against known ground motion, with offsets and gaps in the data."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest
from obspy import Inventory, Stream, Trace
from test_magnitude import SID, T0, VOLCANO, FakeClient, event, full_response, sensitivity_only, velocity_trace

import magnitude

TRUE_UM = 1e-5 / (2 * math.pi * 5) * 1e6  # 10 µm/s at 5 Hz, as displacement


def recorded(offset: float, gap: tuple[float, float] | None = None) -> Stream:
    """The burst from 70 to 90 s with noise on a digitizer offset, without the seconds of the gap."""
    tr = velocity_trace(1e-5, 5.0, 70, 20)
    tr.data = tr.data + offset + np.random.default_rng(1).normal(0, 20, tr.stats.npts)
    if gap is None:
        return Stream([tr])
    t = tr.stats.starttime
    return Stream([tr.slice(t, t + gap[0]), tr.slice(t + gap[1])])


def measured(inv: Inventory, st: Stream) -> dict[str, Any]:
    out: dict[str, Any] = magnitude.measure(FakeClient(inv, st), event("VTB"), VOLCANO, {})  # type: ignore[arg-type]
    return out


def test_displacement_is_obspys() -> None:
    inv = full_response()
    st = recorded(5000)
    got, _ = magnitude.displacement(st, inv, [0.5, 1, 45, 50], 60)
    want: Trace = st[0].copy()
    want.remove_response(inv, output="DISP", pre_filt=[0.5, 1, 45, 50], water_level=60, taper_fraction=0.05)
    mid = slice(2000, -2000)
    assert np.abs(got[0].data[mid] - want.data[mid]).max() < 1e-3 * np.abs(want.data[mid]).max()


@pytest.mark.parametrize("inv", [sensitivity_only(), full_response()])
@pytest.mark.parametrize("offset", [0.0, 5000.0, 50000.0])
@pytest.mark.parametrize("gap", [None, (20.0, 21.0), (50.0, 50.5), (150.0, 151.0)])
def test_offsets_and_gaps_outside_the_event_do_not_change_the_amplitude(
    inv: Inventory, offset: float, gap: tuple[float, float] | None
) -> None:
    (a,) = measured(inv, recorded(offset, gap))["amplitudes"]
    assert a["value"] == pytest.approx(TRUE_UM, rel=0.03)


def test_a_gap_in_the_event_leaves_the_stream_out() -> None:
    # Filled with zeros, half a second missing on an offset of 50000 counts read as ML 1.9 instead of 0.9.
    m = measured(sensitivity_only(), recorded(50000, (75.0, 75.5)))
    assert m["amplitudes"] == [] and "magnitude" not in m
    settings = {**VOLCANO["magnitude"], "streams": [SID, "FDSN:XX_ST02_00_H_H_Z"]}
    whole, broken = recorded(50000), recorded(50000, (75.0, 75.5))

    class Two(FakeClient):
        def get_waveforms(self, net: str, sta: str, loc: str, cha: str, t0: Any, t1: Any) -> Stream:
            return (whole if sta == "ST01" else broken).copy()

    two = Two(sensitivity_only(), whole)
    invs = dict.fromkeys(settings["streams"], two.inv)
    m = magnitude.measure(two, event("VTB"), {"id": "v", "magnitude": settings}, invs)  # type: ignore[arg-type]
    assert [a["sid"] for a in m["amplitudes"]] == [SID]
    assert m["magnitude"] == pytest.approx(math.log10(TRUE_UM) + 1.4, abs=0.02)


def test_has_gap() -> None:
    gaps = recorded(0, (75.0, 75.5)).get_gaps()
    at = T0 - 60
    assert magnitude.has_gap(gaps, at + 70, at + 90) and magnitude.has_gap(gaps, at + 75.2, at + 75.3)
    assert not magnitude.has_gap(gaps, at + 76, at + 90) and not magnitude.has_gap(gaps, at + 60, at + 74)


def test_a_drifting_rate_does_not_stop_the_measurement() -> None:
    """Records at 99.9995 and 100 Hz: ObsPy alone refuses to merge them, and the event got no magnitude."""
    whole = recorded(5000)[0]
    st = Stream(
        [whole.slice(whole.stats.starttime, whole.stats.starttime + 77), whole.slice(whole.stats.starttime + 77.01)]
    )
    st[1].stats.sampling_rate = 99.9995
    (a,) = measured(sensitivity_only(), st)["amplitudes"]
    assert a["value"] == pytest.approx(TRUE_UM, rel=0.03)


def test_a_clipped_stream_is_left_out_of_ml() -> None:
    st = recorded(0)
    limit = 0.7 * float(np.abs(st[0].data).max())
    st[0].data = np.clip(np.round(st[0].data), -round(limit), round(limit))
    assert measured(sensitivity_only(), st)["amplitudes"] == []


def test_clipped_needs_flat_tops() -> None:
    t = np.arange(1000) / 100
    wave = np.round(5000 * np.sin(2 * np.pi * 3 * t + 0.1))
    assert not magnitude.clipped(wave)
    assert magnitude.clipped(np.clip(wave, -4000, 4000))
    assert magnitude.clipped(np.clip(wave, -9999, 4000))  # one side only
    assert not magnitude.clipped(np.round(wave / 500))  # a weak signal repeats its few values
    slow = np.round(5000 * np.sin(2 * np.pi * 0.2 * t))
    assert not magnitude.clipped(slow)  # flat for a few samples at its two tops, as microseism is
    assert not magnitude.clipped(np.zeros(0))
