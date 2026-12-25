"""Relocation runs from the queue: claimed, reported, posted; discarded runs are left alone."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import pytest
from kaldera import PlatformError
from test_locator import STATIONS
from test_nonlinloc import V

from locator import runs as runs_mod
from locator.follower import App
from locator.relocate import Relocated, Result
from locator.runs import Runs, absolute_origin

NOW = datetime.now(timezone.utc)
NLL = "nonlinloc-generic-andesitic-v1"


def iso(t: datetime) -> str:
    return t.isoformat().replace("+00:00", "Z")


def event(eid: str, origins: list[dict[str, Any]], deleted: bool = False) -> dict[str, Any]:
    return {
        "id": eid,
        "version": 2,
        "volcano": "v1",
        "deleted_at": iso(NOW) if deleted else None,
        "picks": [{"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P", "time": iso(NOW)}],
        "origins": origins,
    }


def origin(method: str, depth: float = 2.0, mode: str = "automatic") -> dict[str, Any]:
    return {
        "method": method,
        "time": iso(NOW),
        "latitude": -7.54,
        "longitude": 100.44,
        "depth_km": depth,
        "evaluation_mode": mode,
    }


class Client:
    def __init__(
        self, runs: list[dict[str, Any]], events: dict[str, dict[str, Any]], refuse_progress: bool = False
    ) -> None:
        self.runs, self.events, self.refuse_progress = runs, events, refuse_progress
        self.calls: list[tuple[str, str, Any]] = []

    def _json(self, method: str, path: str, body: Any = None) -> dict[str, Any]:
        self.calls.append((method, path, body))
        if path.startswith("/v1/relocations?"):
            return {"runs": self.runs}
        if path.endswith("/claim"):
            run = next(r for r in self.runs if path.endswith(f"{r['id']}/claim"))
            if run.get("taken"):
                raise PlatformError(409, "taken")
            return run
        if path.endswith("/progress") and self.refuse_progress:
            raise PlatformError(409, "discarded")
        return {}

    def get_event(self, eid: str) -> dict[str, Any]:
        if eid not in self.events:
            raise PlatformError(404, "gone")
        return self.events[eid]


def app_with(client: Client) -> App:
    app = App(client)  # type: ignore[arg-type]
    app.volcanoes = {"v1": V}
    app.stations = dict(STATIONS)
    app.catalogues.ids = ["main"]
    return app


def run(rid: str, ids: list[str], status: str = "queued", age_s: float = 0, **options: Any) -> dict[str, Any]:
    t = iso(NOW - timedelta(seconds=age_s))
    return {
        "id": rid,
        "volcano": "v1",
        "status": status,
        "created_at": t,
        "updated_at": t,
        "event_ids": ids,
        "options": options,
    }


def fake_relocate(seen: list[Any]) -> Any:
    def relocate(v: Any, events: list[Any], stations: Any, **kw: Any) -> Result:
        seen.append((v, events, kw))
        kw["progress"]("relocating", 1, 1)
        res = Result(events=len(events), pairs=1, catalogue_dt=10, cc_dt=4, clusters=1)
        for e in events[:2]:
            loc = {
                "origin": {**origin("growclust-generic-andesitic-v1", 2.2), "evaluation_status": "preliminary"},
                "arrivals": [],
            }
            res.relocated.append((e, loc))
            res.details[e.id] = Relocated(
                1, e.time, e.latitude, e.longitude, 2.2, 1, 2, 1, 6, 4, 0.01, 0.02, 0.05, 0.1, 0.01
            )
        return res

    return relocate


def test_absolute_origin_prefers_the_chosen_model() -> None:
    ev = event(
        "a",
        [
            origin("manual-x", mode="manual"),
            origin("grid-l2-homogeneous-v1"),
            origin(NLL),
            origin("nonlinloc-other-v2"),
        ],
    )
    got = absolute_origin(ev, V, "other-v2")
    assert got is not None and got["method"] == "nonlinloc-other-v2"
    got = absolute_origin(ev, V, "unknown-v1")
    assert got is not None and got["method"] == NLL
    assert absolute_origin(event("b", [origin("manual-x", mode="manual")]), V, "x") is None


def test_a_run_is_claimed_relocated_and_posted(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[Any] = []
    monkeypatch.setattr(runs_mod, "relocate", fake_relocate(seen))
    events = {
        "a": event("a", [origin(NLL)]),
        "b": event("b", [origin(NLL, 3.0)]),
        "c": event("c", [origin(NLL, 4.0)]),
        "d": event("d", []),
        "e": event("e", [origin(NLL)], deleted=True),
    }
    queued = run("r1", ["a", "b", "c", "d", "e", "f"], max_pair_km=1.5)
    client = Client([run("r0", ["a"], status="running"), queued], events)
    assert Runs(app_with(client), lambda: True).poll()
    v, located, _ = seen[0]
    assert v.relocation.max_pair_km == 1.5 and [e.id for e in located] == ["a", "b", "c"]
    claims = [p for m, p, _ in client.calls if p.endswith("/claim")]
    assert claims == ["/v1/relocations/r1/claim"]  # a running run not gone quiet is left to its worker
    method, path, body = client.calls[-1]
    assert (method, path, body["status"]) == ("PUT", "/v1/relocations/r1/result", "done")
    assert body["summary"] == {
        "events": 3, "pairs": 1, "catalogue_dt": 10, "cc_dt": 4, "clusters": 1, "relocated": 2,
        "method": "growclust-generic-andesitic-v1",
    }  # fmt: skip
    by = {r["event_id"]: r for r in body["results"]}
    assert list(by) == ["a", "b", "c", "d", "e", "f"]
    assert by["a"]["origin"]["depth_km"] == 2.2 and by["a"]["before"]["depth_km"] == 2.0 and by["a"]["cluster"] == 1
    assert by["a"]["rms_p_s"] == 0.01 and by["a"]["diff_times"] == 10 and by["a"]["based_on_version"] == 2
    assert by["c"]["skipped"] == "not_clustered" and "origin" not in by["c"]
    assert by["d"]["skipped"] == "no_origin" and by["e"]["skipped"] == "missing" and by["f"]["skipped"] == "missing"
    assert any(p.endswith("/progress") for _, p, _ in client.calls)


def test_a_discarded_run_is_dropped_and_a_failure_posted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(runs_mod, "relocate", fake_relocate([]))
    events = {"a": event("a", [origin(NLL)]), "b": event("b", [origin(NLL)])}
    client = Client([run("r1", ["a", "b"])], events, refuse_progress=True)
    assert Runs(app_with(client), lambda: True).poll()
    assert not any(p.endswith("/result") for _, p, _ in client.calls)

    client = Client([run("r2", ["a", "b"], model="unknown")], events)
    Runs(app_with(client), lambda: True).poll()
    _, path, body = client.calls[-1]
    assert path == "/v1/relocations/r2/result" and body["status"] == "failed" and "unknown" in body["error"]


def test_a_quiet_run_is_taken_over_and_a_taken_one_skipped() -> None:
    quiet = run("r1", ["a"], status="running", age_s=900)
    taken = {**run("r0", ["a"]), "taken": True}
    client = Client([taken, quiet], {})
    runs = Runs(app_with(client), lambda: True)
    assert [r["id"] for r in runs.open_runs()] == ["r1", "r0"]
