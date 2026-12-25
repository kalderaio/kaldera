"""Families from synthetic repeats with known membership: recall, precision and the CC values."""

from __future__ import annotations

import itertools
from datetime import timedelta

import numpy as np
import pytest
from synth import STATIONS, FakeSource, World, build

from similarity.multiplets import Multiplets, anchors
from similarity.settings import Tuning, tuning
from similarity.store import MemoryStore

TUNE = Tuning(volcano="testvolcano", enabled=True, stations=STATIONS, cc_threshold=0.8, min_stations=2)


def run_all(world: World, tune: Tuning = TUNE, order: list[int] | None = None) -> tuple[MemoryStore, Multiplets]:
    store = MemoryStore()
    m = Multiplets(store, FakeSource(world))
    evs = world.catalogue()
    for i in order or range(len(evs)):
        m.process(evs[i], tune)
    return store, m


def pairs_of(groups: list[set[str]]) -> set[tuple[str, str]]:
    return {tuple(sorted(p)) for g in groups for p in itertools.combinations(g, 2)}  # type: ignore[misc]


def test_families_match_the_truth() -> None:
    world = build()
    store, _ = run_all(world)
    got = [set(store.members(f.id)) for f in store.families("testvolcano")]
    truth: dict[str, set[str]] = {}
    for e in world.events:
        if e.family and e.in_catalogue:
            truth.setdefault(e.family, set()).add(e.id)
    want = list(truth.values())
    gp, wp = pairs_of(got), pairs_of(want)
    recall = len(gp & wp) / len(wp)
    precision = len(gp & wp) / len(gp)
    assert recall == 1.0 and precision == 1.0, (recall, precision)
    assert sorted(map(sorted, got)) == sorted(map(sorted, want))
    # Unique events stay out of every family.
    members = {e for g in got for e in g}
    assert not any(e.startswith("U-") for e in members)


def test_cc_values() -> None:
    world = build()
    store, _ = run_all(world)
    same: list[float] = []
    other: list[float] = []
    for p in store.pairs("testvolcano", 0.0):
        fa, fb = p.a.split("-")[0], p.b.split("-")[0]
        (same if fa == fb and fa != "U" else other).append(p.cc)
        assert p.stations >= 2 and set(p.station_cc) <= set(STATIONS)
    assert min(same) > 0.95, min(same)
    assert all(c < 0.8 for c in other)
    # The noise lowers each pair's CC by about the expected amount: two noisy copies of a wavelet.
    assert np.median(same) == pytest.approx(0.99, abs=0.01)


def test_order_does_not_change_the_families() -> None:
    world = build(seed=11)
    a, _ = run_all(world)
    n = len(world.catalogue())
    rng = np.random.default_rng(0)
    b, _ = run_all(world, order=list(rng.permutation(n)))
    fa = sorted(sorted(a.members(f.id)) for f in a.families("testvolcano"))
    fb = sorted(sorted(b.members(f.id)) for f in b.families("testvolcano"))
    assert fa == fb


def test_noisier_data_and_a_missing_station() -> None:
    world = build(noise=0.1, seed=5)
    store = MemoryStore()
    m = Multiplets(store, FakeSource(world, missing=frozenset({"XX.ST04"})))
    for ev in world.catalogue():
        m.process(ev, TUNE)
    got = [set(store.members(f.id)) for f in store.families("testvolcano")]
    want = [
        {e.id for e in world.events if e.family == f and e.in_catalogue}
        for f in sorted({e.family for e in world.events if e.family})
    ]
    gp, wp = pairs_of(got), pairs_of(want)
    assert len(gp & wp) / len(wp) == 1.0
    assert gp <= wp  # no false links
    assert all("XX.ST04" not in store.windows([e.id]).get(e.id, {}) for e in world.events if e.in_catalogue)


def test_raising_the_threshold_reclusters_from_stored_pairs() -> None:
    world = build(noise=0.3, seed=9)
    store, m = run_all(world)
    before = {f.id: set(store.members(f.id)) for f in store.families("testvolcano")}
    strict = Tuning(**{**TUNE.__dict__, "cc_threshold": 0.97})
    m.recluster(strict)
    after = {f.id: set(store.members(f.id)) for f in store.families("testvolcano")}
    assert sum(map(len, after.values())) < sum(map(len, before.values()))
    m.recluster(TUNE)
    again = {f.id: set(store.members(f.id)) for f in store.families("testvolcano")}
    assert sorted(map(sorted, again.values())) == sorted(map(sorted, before.values()))


def test_deleted_event_leaves_its_family() -> None:
    world = build()
    store, m = run_all(world)
    f = store.families("testvolcano")[0]
    victim = store.members(f.id)[0]
    store.delete_event(victim)
    m.recluster(TUNE)
    assert victim not in {e for x in store.families("testvolcano") for e in store.members(x.id)}


def test_anchors_from_picks_or_predicted_from_the_origin() -> None:
    ev = {
        "time": "2026-11-01T00:00:00Z",
        "origin": {"time": "2026-11-01T00:00:00Z", "latitude": -7.54, "longitude": 100.44, "depth_km": 3.0},
        "picks": [
            {"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P", "time": "2026-11-01T00:00:01.5Z"},
            {"sid": "FDSN:XX_ST01_00_H_H_E", "phase": "P", "time": "2026-11-01T00:00:01.4Z"},
        ],
    }
    t = Tuning(volcano="v", stations=("XX.ST01", "XX.ST02", "XX.ST09"), vp_km_s=3.0)
    a = anchors(ev, t, {"XX.ST02": (-7.54, 100.44, 0.0)})
    assert a["XX.ST01"][1] is False and a["XX.ST01"][0].microsecond == 400_000
    assert a["XX.ST02"][1] is True and a["XX.ST02"][0].second == 1  # 3 km at 3 km/s
    assert "XX.ST09" not in a
    s = Tuning(volcano="v", stations=("XX.ST01",), phase="S", vp_vs=2.0)
    assert anchors(ev, s, {})["XX.ST01"][0] - a["XX.ST01"][0] == timedelta(seconds=1.4)


def test_settings_block_and_signature() -> None:
    v = {"stations": ["XX.A", "XX.B"], "location": {"vp_km_s": 2.5}, "similarity": {"enabled": True, "band_hz": [1, 8]}}
    t = tuning("v", v)
    assert t.enabled and t.stations == ("XX.A", "XX.B") and t.band_hz == (1, 8) and t.vp_km_s == 2.5
    assert t.signature != tuning("v", {**v, "similarity": {"enabled": True}}).signature
    assert (
        t.signature
        == tuning("v", {**v, "similarity": {"enabled": True, "band_hz": [1, 8], "cc_threshold": 0.9}}).signature
    )
