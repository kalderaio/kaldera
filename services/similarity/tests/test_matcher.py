"""Template matching on synthetic repeats: the hidden members are found (recall), nothing else is (precision), at
the right time, with the right CC and amplitude ratio."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import numpy as np
import pytest
from synth import STATIONS, FakeSource, World, build
from test_multiplets import TUNE

from similarity.catalogue import event_body
from similarity.matcher import Matcher, make_template
from similarity.multiplets import Multiplets
from similarity.settings import Tuning
from similarity.store import Detection, MemoryStore, Run, Template


def setup(world: World) -> tuple[MemoryStore, Matcher]:
    store = MemoryStore()
    m = Multiplets(store, FakeSource(world))
    for ev in world.catalogue():
        m.process(ev, TUNE)
    return store, Matcher(store, FakeSource(world))


def family_of(store: MemoryStore, prefix: str) -> str:
    return next(f.id for f in store.families("testvolcano") if store.members(f.id)[0].startswith(prefix))


def batch(store: MemoryStore, matcher: Matcher, world: World, tpl: Template, post: bool = False) -> Run:
    end = world.start + timedelta(seconds=len(world.data[STATIONS[0]]) / 100.0)
    r = Run("run-1", "testvolcano", "batch", [tpl.id], world.start, end, post, "running", "t", world.start)
    store.put_run(r)
    return matcher.run_batch(r, TUNE)


def test_family_template_finds_the_hidden_repeats() -> None:
    world = build(hours=4)
    store, matcher = setup(world)
    fid = family_of(store, "F1")
    tpl = make_template(store, TUNE, "F1", "tester", family_id=fid)
    store.put_template(tpl)
    out = batch(store, matcher, world, tpl)
    assert out.status == "done" and out.progress == 1.0 and out.stats["seconds_scanned"] == 4 * 3600
    dets = store.detections(run_id="run-1")
    # The template's reference is its master's origin time, so a match is the repeat's origin time.
    truth = [e for e in world.events if e.family == "F1"]
    found = {e.id: next((d for d in dets if abs((d.time - e.time).total_seconds()) < 0.05), None) for e in truth}
    recall = sum(1 for d in found.values() if d) / len(truth)
    precision = sum(1 for d in found.values() if d) / len(dets)
    assert recall == 1.0 and precision == 1.0, (recall, precision, len(dets))
    for e in truth:
        d = found[e.id]
        assert d is not None and d.cc > 0.9 and d.stations == 4
        master = store.event(store.family(fid).master or "")  # type: ignore[union-attr]
        assert master is not None
        true_ratio = e.amplitude / next(x.amplitude for x in world.events if x.id == master.id)
        assert d.amplitude_ratio is not None
        # The stack carries the master's energy, so the ratio is relative to the master.
        assert d.amplitude_ratio == pytest.approx(true_ratio, rel=0.15)
    assert store.traces("run-1", tpl.id, world.start, world.start + timedelta(hours=4))


def test_event_template_and_repeat_scans_add_nothing() -> None:
    world = build(hours=3, seed=21)
    store, matcher = setup(world)
    ev = next(e for e in world.events if e.family == "F0" and e.in_catalogue)
    tpl = make_template(store, TUNE, "one event", "tester", event_id=ev.id)
    store.put_template(tpl)
    batch(store, matcher, world, tpl)
    n = len(store.detections(template_id=tpl.id))
    assert n == sum(1 for e in world.events if e.family == "F0")
    r2 = Run(
        "run-2",
        "testvolcano",
        "batch",
        [tpl.id],
        world.start,
        world.start + timedelta(hours=3),
        False,
        "running",
        "t",
        world.start,
    )
    store.put_run(r2)
    matcher.run_batch(r2, TUNE)
    assert len(store.detections(template_id=tpl.id)) == n  # the same template's detections are not repeated


def test_reporting_marks_each_detection() -> None:
    world = build(hours=2, seed=4)
    store, _ = setup(world)
    calls: list[tuple[str, float]] = []

    def report(d: Detection, tpl: Template, tune: Tuning) -> tuple[str, str | None]:
        calls.append((d.template_id, d.cc))
        return ("created", f"ev-{len(calls)}") if len(calls) % 2 else ("matched", "existing")

    matcher = Matcher(store, FakeSource(world), report)
    tpl = make_template(store, TUNE, "F2", "tester", family_id=family_of(store, "F2"))
    store.put_template(tpl)
    out = batch(store, matcher, world, tpl, post=True)
    dets = store.detections(run_id="run-1")
    assert len(calls) == len(dets) and out.stats["created"] + out.stats["matched"] == len(dets)
    assert {d.outcome for d in dets} == {"created", "matched"}


def test_continuous_follows_the_active_templates() -> None:
    world = build(hours=3, seed=8)
    store, matcher = setup(world)
    tpl = make_template(store, TUNE, "F0", "tester", family_id=family_of(store, "F0"))
    store.put_template(tpl)
    now = world.start + timedelta(hours=2, seconds=TUNE.match.lag_s)
    run = matcher.continuous(TUNE, now)
    assert run is not None and run.cursor == world.start + timedelta(hours=2) and run.templates == [tpl.id]
    first = len(store.detections(run_id=run.id))
    assert first == sum(
        1
        for e in world.events
        if e.family == "F0"
        and e.time < world.start + timedelta(hours=2) - timedelta(seconds=5)
        and e.time >= world.start + timedelta(hours=1)
    )
    store.update_template(tpl.id, None, False)
    assert matcher.continuous(TUNE, now + timedelta(hours=1)).cursor == run.cursor  # type: ignore[union-attr]


def test_event_body_has_the_marks_and_picks() -> None:
    world = build(hours=1, seed=2)
    store, _ = setup(world)
    tpl = make_template(store, TUNE, "F0 stack", "tester", family_id=family_of(store, "F0"))
    d = Detection(
        "det-1",
        "run-1",
        tpl.id,
        "testvolcano",
        tpl.family_id,
        world.start + timedelta(minutes=5),
        0.87,
        0.4,
        0.04,
        3,
        dict.fromkeys(STATIONS[:3], 0.87),
        1.2,
        None,
        "recorded",
        world.start,
    )
    body: dict[str, Any] = event_body(d, tpl, TUNE)
    assert body["method"] == "template-v1" and body["evaluation_mode"] == "automatic" and body["type"] == "AUTO"
    assert "F0 stack" in body["note"] and "CC 0.87" in body["note"] and tpl.family_id in body["note"]
    assert len(body["picks"]) == 3 and all(p["phase"] == "P" for p in body["picks"])
    assert np.isfinite(body["duration_s"])
