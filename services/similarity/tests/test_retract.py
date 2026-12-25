"""A reviewer takes a run's posted events back out: only the service's own, unreviewed events; the outcome recorded."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import pytest
from kaldera import PlatformError
from kaldera.service.authz import Caller
from kaldera.service.http import ApiError, Request

from similarity.api import Api
from similarity.catalogue import CatalogueRetractor
from similarity.multiplets import Multiplets
from similarity.store import Detection, MemoryStore, Run

T = datetime(2026, 11, 1, tzinfo=timezone.utc)
ME = Caller("user", "reviewer@example.org")


def det(i: int, run: str, outcome: str, event: str | None, cc: float = 0.7) -> Detection:
    t = T + timedelta(minutes=i)
    return Detection(f"det-{run}-{i}", run, "tpl-1", "v", None, t, cc, 0.4, 0.05, 3, {}, None, event, outcome, t)


def setup(retract: Any, status: str = "done") -> tuple[MemoryStore, Api]:
    store = MemoryStore()
    store.put_run(Run("run-1", "v", "batch", ["tpl-1"], T, T + timedelta(hours=2), True, status, "r", T))
    store.put_run(Run("run-2", "v", "batch", ["tpl-1"], T, T + timedelta(hours=2), True, "done", "r", T))
    for d in [
        det(1, "run-1", "created", "ev-1", 0.6),
        det(2, "run-1", "created", "ev-2", 0.9),
        det(3, "run-1", "merged", "ev-3"),
        det(4, "run-1", "matched", "ev-4"),
        det(5, "run-1", "created", "ev-5"),
        det(6, "run-1", "created", "ev-6"),
        det(7, "run-1", "recorded", None),
        det(50, "run-2", "merged", "ev-6"),
    ]:
        store.add_detection(d, 0.0)
    mult = Multiplets(store, None)  # type: ignore[arg-type]
    api = Api(store, mult, dict, now=lambda: T + timedelta(days=1), retract=retract, spawn=lambda f: f())
    return store, api


def call(api: Api, run: str, body: Any = None) -> dict[str, Any]:
    req = Request({}, {"id": run}, body, ME)
    out: dict[str, Any] = api.retract_run(req)
    assert req.status == 202
    return out


def test_only_created_unshared_events_are_removed_and_recorded() -> None:
    answers = {"ev-1": "removed", "ev-2": "reviewed", "ev-5": "gone"}
    asked: list[str] = []

    def retract(eid: str) -> str:
        asked.append(eid)
        return answers[eid]

    store, api = setup(retract)
    call(api, "run-1")
    assert asked == ["ev-1", "ev-2", "ev-5"]
    rec = store.run("run-1").stats["retraction"]  # type: ignore[union-attr]
    assert rec["status"] == "done" and rec["by"] == "reviewer@example.org" and rec["finished_at"]
    assert (rec["candidates"], rec["removed"], rec["reviewed"], rec["gone"], rec["shared"]) == (4, 1, 1, 1, 1)
    outcomes = {d.event_id: d.outcome for d in store.detections(run_id="run-1")}
    assert outcomes["ev-1"] == "retracted" and outcomes["ev-2"] == "created" and outcomes["ev-3"] == "merged"


def test_below_cc_and_failures() -> None:
    def retract(eid: str) -> str:
        raise PlatformError(503, "down")

    store, api = setup(retract)
    call(api, "run-1", {"below_cc": 0.65})
    rec = store.run("run-1").stats["retraction"]  # type: ignore[union-attr]
    assert (rec["candidates"], rec["failed"], rec["removed"]) == (1, 1, 0)


@pytest.mark.parametrize(
    ("status", "body", "code"),
    [("running", None, 409), ("done", {"below_cc": 2}, 400), ("done", {"x": 1}, 400)],
)
def test_refusals(status: str, body: Any, code: int) -> None:
    _, api = setup(lambda e: "removed", status)
    with pytest.raises(ApiError) as e:
        call(api, "run-1", body)
    assert e.value.status == code


def test_a_running_retraction_is_not_started_twice() -> None:
    store, api = setup(lambda e: "removed")
    store.update_run("run-1", stats={"retraction": {"status": "running", "at": "2026-11-01T23:59:00Z"}})
    with pytest.raises(ApiError) as e:
        call(api, "run-1")
    assert e.value.status == 409


def test_no_catalogue_is_unavailable() -> None:
    _, api = setup(None)
    with pytest.raises(ApiError) as e:
        call(api, "run-1")
    assert e.value.status == 503


class FakeEvents:
    def __init__(self, ev: dict[str, Any] | None, conflicts: int = 0) -> None:
        self.ev, self.conflicts, self.deleted = ev, conflicts, 0

    def get_event(self, eid: str) -> dict[str, Any]:
        if self.ev is None:
            raise PlatformError(404, "not found")
        return self.ev

    def delete_event(self, eid: str, version: int) -> dict[str, Any]:
        if self.conflicts:
            self.conflicts -= 1
            raise PlatformError(412, "changed")
        self.deleted += 1
        return {}


def ev(**kw: Any) -> dict[str, Any]:
    return {
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
        "method": "template-v1",
        "version": 3,
    } | kw


def test_retractor_decides_by_the_event() -> None:
    assert CatalogueRetractor(FakeEvents(None))("e") == "gone"
    assert CatalogueRetractor(FakeEvents(ev(deleted_at="2026-11-01T00:00:00Z")))("e") == "gone"
    assert CatalogueRetractor(FakeEvents(ev(evaluation_status="reviewed")))("e") == "reviewed"
    assert CatalogueRetractor(FakeEvents(ev(evaluation_mode="manual")))("e") == "reviewed"
    assert CatalogueRetractor(FakeEvents(ev(method="stalta-v1+template-v1")))("e") == "shared"
    f = FakeEvents(ev(), conflicts=1)
    assert CatalogueRetractor(f)("e") == "removed" and f.deleted == 1
