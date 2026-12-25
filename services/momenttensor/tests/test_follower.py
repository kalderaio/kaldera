"""Automatic runs: which events are queued, and only once per origin."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timezone
from typing import Any

from conftest import FakeClient, event, tune

from momenttensor.follower import Follower
from momenttensor.store import MemoryStore


def follower(events: list[dict[str, Any]], enabled: bool = True) -> tuple[Follower, MemoryStore]:
    store = MemoryStore()
    t = replace(tune(), enabled=enabled)
    return Follower(FakeClient(events), store, lambda: {"testvolcano": t}), store


def test_a_large_located_event_is_queued_once() -> None:
    f, store = follower([event()])
    f.on_change("measure", {"id": "ev1", "catalogue": "main", "volcano": "testvolcano", "magnitude": 3.1})
    f.on_change("locate", {"id": "ev1", "catalogue": "main", "volcano": "testvolcano", "magnitude": 3.1})
    (r,) = store.runs()
    assert r.automatic and r.origin_id == "or1" and r.created_by == "service:momenttensor" and r.options == {}


def test_what_is_not_queued() -> None:
    small = event("small", magnitude=2.0)
    unlocated = event("unlocated", origin=False)
    other = event("other", catalogue="drafts")
    done = event("done")
    done["moment_tensor"] = {"id": "mt1"}
    done["moment_tensors"] = [done["moment_tensor"]]
    f, store = follower([small, unlocated, other, done])
    for ev in (small, unlocated, other, done):
        f.on_change("measure", ev)
    f.on_change("delete", event())
    assert store.runs() == []
    off, store2 = follower([event()], enabled=False)
    off.on_change("measure", event())
    assert store2.runs() == []


def test_a_failed_run_does_not_block_and_a_new_origin_queues_again() -> None:
    f, store = follower([event()])
    f.on_change("measure", event())
    (r,) = store.runs()
    store.finish(r.id, [], status="failed", error="no data")
    f.on_change("update", event())
    assert len(store.runs()) == 2
    f.client.events["ev1"]["origin"] = {**f.client.events["ev1"]["origin"], "id": "or2"}
    f.on_change("prefer", {"id": "ev1", "catalogue": "main", "volcano": "testvolcano", "magnitude": 3.1})
    assert sorted(x.origin_id for x in store.runs()) == ["or1", "or1", "or2"]


def test_backfill() -> None:
    f, store = follower([event("a"), event("b", magnitude=1.0), event("c")])
    now = datetime.now(timezone.utc)
    assert f.backfill(now, now) == 2
    assert f.backfill(now, now) == 0
    assert sorted(r.event_id for r in store.runs()) == ["a", "c"]
