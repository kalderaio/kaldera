"""The live computation over a synthetic hour: the track is recovered within the grid spacing, DR is stored and
published as the stations' derived streams, and the DR alarm fires."""

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta

import numpy as np
import pytest
from conftest import T0, TUNE, FakePublisher, FakeSource, track

from asl import alarms
from asl.amplitude import dr_body
from asl.geo import slant
from asl.pipeline import DR_GAIN, Pipeline, dr_sid, runs
from asl.store import MemoryStore


def test_track_dr_and_alarm() -> None:
    store = MemoryStore()
    pub = FakePublisher({"XX.S00", "XX.S01"})
    p = Pipeline(store, FakeSource(), pub)  # type: ignore[arg-type]
    start = T0.timestamp()
    stats = p.compute(TUNE, start, start + 3600)
    assert stats["windows"] == 60 and stats["located"] == 60 and stats["dr_minutes"] == 60 * 7
    rows = store.locations("testvolcano", T0, T0 + timedelta(hours=1))
    assert len(rows) == 60
    for r in rows:
        e, n, _, a0 = track(r.time.timestamp())
        assert max(abs(r.e_m - e), abs(r.n_m - n)) <= TUNE.grid.spacing_m
        assert r.a0 == pytest.approx(a0, rel=0.1) and not r.at_edge and r.stations == 7
    dr = store.dr("testvolcano", T0, T0 + timedelta(minutes=1), "XX.S02")
    assert len(dr) == 1 and dr[0].located
    model = p.model(TUNE)
    assert model is not None
    s = next(x for x in model.stations if x.code == "XX.S02")
    loc = rows[0]
    dist = slant(loc.e_m, loc.n_m, loc.elevation_m, s)
    assert dr[0].distance_m == pytest.approx(dist)
    sent = {(st, ch) for st, ch, _, _ in pub.sent}
    assert sent == {("XX.S00", "UXB"), ("XX.S00", "UXS"), ("XX.S01", "UXB"), ("XX.S01", "UXS")}
    first = next(v for st, ch, _, v in pub.sent if st == "XX.S00" and ch == "UXB")
    assert len(first) == 60 and first[0] > 0
    assert dr_sid("XX.S00", "UXB") == "FDSN:XX_S00_DR_U_X_B"
    assert dr_body(1e-6, 1000) * DR_GAIN == 1000.0
    now = T0 + timedelta(hours=1)
    fired = alarms.alarms({"testvolcano": TUNE}, store, now)
    assert len(fired) == 1 and fired[0]["kind"] == "dr_high" and fired[0]["value"] >= 1.0
    quiet = replace(TUNE, dr=replace(TUNE.dr, alarm_cm2=1e6))
    assert alarms.alarms({"testvolcano": quiet}, store, now) == []


def test_dr_only_and_runs() -> None:
    store = MemoryStore()
    p = Pipeline(store, FakeSource())
    stats = p.compute(replace(TUNE, enabled=False), T0.timestamp(), T0.timestamp() + 600)
    assert stats["located"] == 0 and stats["dr_minutes"] == 70
    assert not any(r.located for r in store.dr("testvolcano", T0, T0 + timedelta(hours=1)))
    nan = float("nan")
    assert runs(np.array([0.0, 60, 120, 180, 300]), np.array([1.0, 2, nan, 3, 4])) == [
        (0.0, [1.0, 2.0]),
        (180.0, [3.0]),
        (300.0, [4.0]),
    ]
