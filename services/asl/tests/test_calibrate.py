"""Coda normalisation recovers site factors from synthetic located events, up to the network's geometric mean."""

from __future__ import annotations

import math
from datetime import timedelta

import numpy as np
import pytest
from conftest import STATIONS, T0, TUNE, FakeSource

from asl.calibrate import CodaParams, calibrate, process_queue, solve
from asl.store import Calibration, MemoryStore

TRUE = {s.code: f for s, f in zip(STATIONS, [1.6, 0.8, 1.0, 0.7, 1.3, 2.1, 0.9], strict=True)}


def world() -> FakeSource:
    src = FakeSource()
    rng = np.random.default_rng(5)
    for j in range(6):
        eid = f"ev{j}"
        t = T0 + timedelta(hours=2, minutes=10 * j)
        src.events[eid] = {
            "id": eid,
            "time": t.isoformat(),
            "magnitude": 1.0 + j / 10,
            "origin": {
                "time": t.isoformat().replace("+00:00", "Z"),
                "latitude": -7.545,
                "longitude": 100.44,
                "depth_km": 2.0,
            },
        }
        level = 10 ** rng.uniform(-7, -6)
        src.coda[eid] = {c: level * f * math.exp(rng.normal(0, 0.03)) for c, f in TRUE.items()}
    src.events["unlocated"] = {"id": "unlocated", "time": T0.isoformat(), "origin": None}
    return src


def test_solve_is_mean_zero() -> None:
    s, _, res = solve(np.array([[1.0, 2.0, np.nan], [2.0, 3.0, 4.0]]))
    assert abs(s.sum()) < 1e-9 and np.nanmax(np.abs(res)) < 1e-6


def test_recovers_site_factors() -> None:
    factors, per_event = calibrate(TUNE, world(), [*(f"ev{j}" for j in range(6)), "unlocated"], CodaParams(window_s=5))
    gm = math.exp(np.mean(np.log(list(TRUE.values()))))
    for code, f in TRUE.items():
        assert factors[code]["factor"] == pytest.approx(f / gm, rel=0.06)
        assert factors[code]["events"] == 6 and factors[code]["scatter_log10"] < 0.05
    assert sum(e["used"] for e in per_event) == 6 and per_event[-1]["reason"] == "not located"
    with pytest.raises(ValueError):
        calibrate(TUNE, world(), ["ev0", "unlocated"], CodaParams())


def test_queue() -> None:
    store = MemoryStore()
    src = world()
    c = Calibration("cal-1", "testvolcano", ["ev0", "ev1", "ev2"], vars(CodaParams()), "queued", "pending", "me", T0)
    bad = Calibration(
        "cal-2", "nowhere", ["ev0", "ev1"], vars(CodaParams()), "queued", "pending", "me", T0 + timedelta(seconds=1)
    )
    store.put_calibration(c)
    store.put_calibration(bad)
    assert process_queue(store, src, lambda: {"testvolcano": TUNE}) == 2
    done, failed = store.calibration("cal-1"), store.calibration("cal-2")
    assert done and done.status == "done" and len(done.factors) == 7 and done.finished_at
    assert failed and failed.status == "failed" and "no ASL settings" in failed.error
