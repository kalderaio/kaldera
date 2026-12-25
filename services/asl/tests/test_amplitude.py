"""Reduced displacement against a hand-calculated case, window RMS, and response correction through ObsPy."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest
from obspy import Inventory, Stream, Trace, UTCDateTime
from obspy.core.inventory import Channel, Network, Response, Station

from asl.amplitude import dr_body, dr_surface, motion_from_velocity, window_rms
from asl.waves import PlatformSource


def test_dr_hand_calculated() -> None:
    # 1 µm RMS displacement at 5 km: body 1e-4 cm × 5e5 cm = 50 cm²; surface with beta 1500 m/s at 7.0711 Hz:
    # lambda = 212.13 m = 21213 cm, sqrt(5e5 × 21213) = 102988 cm, × 1e-4 cm = 10.30 cm².
    assert dr_body(1e-6, 5000.0) == pytest.approx(50.0)
    assert dr_surface(1e-6, 5000.0, 1500.0, math.sqrt(50.0)) == pytest.approx(10.2988, rel=1e-4)


def test_window_rms_needs_coverage() -> None:
    rate = 100.0
    x = np.ones(6000) * 2.0
    x[4000:] = np.nan
    out = window_rms(x, 0.0, rate, np.array([0.0, 30.0, 40.0]), 20.0)
    assert out[0] == pytest.approx(2.0) and math.isnan(out[1]) and math.isnan(out[2])


def test_dr_from_a_sinusoid_end_to_end() -> None:
    # A 7 Hz sinusoid of 10 µm/s peak velocity: displacement peak 10e-6 / (2 pi 7), RMS that / sqrt 2.
    rate, f, v = 100.0, 7.0, 10e-6
    t = np.arange(int(180 * rate)) / rate
    m = motion_from_velocity("XX.A", 0.0, rate, v * np.sin(2 * math.pi * f * t), (5.0, 10.0))
    a = window_rms(m.displacement, 0.0, rate, np.array([60.0]), 60.0)[0]
    expect = v / (2 * math.pi * f) / math.sqrt(2)
    assert a == pytest.approx(expect, rel=0.03)
    assert dr_body(a, 3000.0) == pytest.approx(expect * 100 * 3000 * 100, rel=0.03)


class FakeClient:
    """FDSN station and dataselect for one station with a flat response of 8e8 counts per m/s."""

    token = "t"

    def __init__(self, rate: float = 100.0, stages: bool = True) -> None:
        resp = Response.from_paz(zeros=[], poles=[], stage_gain=8e8, input_units="M/S", output_units="COUNTS")
        resp.instrument_sensitivity.frequency = 1.0
        if not stages:
            resp.response_stages = []
        ch = Channel("HHZ", "00", -7.55, 100.44, 2000.0, 0.0, sample_rate=rate, response=resp)
        self.inv = Inventory(networks=[Network("XX", stations=[Station("A", -7.55, 100.44, 2000.0, channels=[ch])])])
        self.rate = rate

    def get_stations(self, **_: Any) -> Inventory:
        return self.inv

    def get_waveforms_bulk(self, sel: list[Any]) -> Stream:
        t0, t1 = sel[0][4], sel[0][5]
        n = int((t1 - t0) * self.rate)
        t = np.arange(n) / self.rate
        counts = 8e8 * 5e-6 * np.sin(2 * math.pi * 7.0 * t)
        return Stream(
            [
                Trace(
                    counts.astype(np.int32),
                    header={
                        "network": "XX",
                        "station": "A",
                        "location": "00",
                        "channel": "HHZ",
                        "sampling_rate": self.rate,
                        "starttime": t0,
                    },
                )
            ]
        )


def test_platform_source_removes_the_response() -> None:
    src = PlatformSource(FakeClient())
    start = UTCDateTime("2026-11-01T00:00:00").timestamp
    got = src.motion(["XX.A"], "HHZ", (5.0, 10.0), start, start + 120)
    m = got["XX.A"]
    rms = window_rms(m.velocity, m.start, m.rate, np.array([start + 30]), 60.0)[0]
    assert rms == pytest.approx(5e-6 / math.sqrt(2), rel=0.05)
    assert [s.code for s in src.stations(["XX.A"], "HHZ")] == ["XX.A"]


def test_platform_source_uses_a_sensitivity_without_stages() -> None:
    src = PlatformSource(FakeClient(stages=False))
    start = UTCDateTime("2026-11-01T00:00:00").timestamp
    m = src.motion(["XX.A"], "HHZ", (5.0, 10.0), start, start + 120)["XX.A"]
    rms = window_rms(m.velocity, m.start, m.rate, np.array([start + 30]), 60.0)[0]
    assert rms == pytest.approx(5e-6 / math.sqrt(2), rel=0.05)
