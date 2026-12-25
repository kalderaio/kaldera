"""The served API: permissions checked on the event's catalogue through IAM, run creation rules, runs and fits."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator
from datetime import datetime, timezone
from typing import Any

import pytest
from conftest import FakeClient, FakeIam, event, token, tune
from kaldera.service.authz import Authorizer
from kaldera.service.http import Readiness, serve

from momenttensor.api import Api
from momenttensor.store import Fit, MemoryStore, Run


class Served:
    def __init__(self) -> None:
        self.store = MemoryStore()
        self.client = FakeClient([event(), event("ev2", origin=False), event("ev3", catalogue="private")])
        self.iam = FakeIam()
        self.woken = threading.Event()
        api = Api(self.store, self.client.get_event, lambda: {"testvolcano": tune()}, wake=self.woken.set)
        self.srv = serve("127.0.0.1:0", api, Authorizer("http://iam", ttl_s=0, fetch=self.iam), Readiness({}))
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"

    def call(self, method: str, path: str, who: str | None = None, body: Any = None) -> tuple[int, Any]:
        h = {"Content-Type": "application/json"}
        if who:
            h["Authorization"] = f"Bearer {token(who)}"
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")


@pytest.fixture
def served() -> Iterator[Served]:
    s = Served()
    yield s
    s.srv.shutdown()


def test_health(served: Served) -> None:
    assert served.call("GET", "/healthz") == (200, {"ok": True})
    assert served.call("GET", "/readyz")[0] == 200


def test_an_analyst_queues_a_run(served: Served) -> None:
    code, run = served.call(
        "POST", "/v1/runs", "analyst@example.org", {"event_id": "ev1", "inversion_type": "full", "band_hz": [0.2, 1]}
    )
    assert code == 202, run
    assert run["status"] == "queued" and run["event_id"] == "ev1" and run["catalogue"] == "main"
    assert run["origin_id"] == "or1" and run["created_by"] == "analyst@example.org"
    assert run["options"] == {"inversion_type": "full", "band_hz": [0.2, 1.0]}
    assert served.woken.is_set()
    code, out = served.call("GET", "/v1/runs?event_id=ev1", "viewer@example.org")
    assert code == 200 and [r["id"] for r in out["runs"]] == [run["id"]]


def test_permissions(served: Served) -> None:
    assert served.call("POST", "/v1/runs", None, {"event_id": "ev1"})[0] == 401
    assert served.call("POST", "/v1/runs", "viewer@example.org", {"event_id": "ev1"})[0] == 403
    assert served.call("POST", "/v1/runs", "stranger@example.org", {"event_id": "ev1"})[0] == 401
    assert served.call("POST", "/v1/runs", "analyst@example.org", {"event_id": "ev3"})[0] == 403
    assert served.call("GET", "/v1/runs?event_id=ev1", "outsider@example.org")[0] == 403
    assert served.call("GET", "/v1/runs?event_id=ev3", "outsider@example.org")[0] == 200
    served.iam.down = True
    assert served.call("GET", "/v1/runs?event_id=ev1", "viewer@example.org")[0] == 503


def test_creation_rules(served: Served) -> None:
    a = "analyst@example.org"
    assert served.call("POST", "/v1/runs", a, {"event_id": "nope"})[0] == 404
    assert served.call("POST", "/v1/runs", a, {"event_id": "ev2"})[0] == 409
    assert served.call("POST", "/v1/runs", a, {})[0] == 400
    assert served.call("POST", "/v1/runs", a, {"event_id": "ev1", "colour": "red"})[0] == 400
    assert served.call("POST", "/v1/runs", a, {"event_id": "ev1", "inversion_type": "magic"})[0] == 400
    assert served.call("POST", "/v1/runs", a, {"event_id": "ev1", "band_hz": [1, 0.5]})[0] == 400
    assert served.call("POST", "/v1/runs", a, {"event_id": "ev1", "band_hz": [0.1, 9]})[0] == 400
    assert served.call("POST", "/v1/runs", a, {"event_id": "ev1", "stations": ["not a code"]})[0] == 400
    assert served.call("POST", "/v1/runs", a, {"event_id": "ev1", "model": "nonesuch"})[0] == 400
    code, run = served.call(
        "POST", "/v1/runs", a, {"event_id": "ev1", "stations": ["XX.S1", "XX.S2"], "model": "other"}
    )
    assert code == 202 and run["options"] == {"stations": ["XX.S1", "XX.S2"], "model": "other"}


def test_a_run_with_its_fits(served: Served) -> None:
    now = datetime.now(timezone.utc)
    served.store.put_run(Run("mtr_a", "ev1", "main", "testvolcano", "x", now, origin_id="or1"))
    served.store.put_run(Run("mtr_b", "ev3", "private", "testvolcano", "x", now))
    fit = Fit("FDSN:XX_S0__H_H", "Z", now, 2.5, [0.0, 1e-6], [0.0, 0.9e-6], 81.0, 0.4)
    served.store.finish(
        "mtr_a", [fit], status="done", moment_tensor_id="mt9", result={"mw": 2.9}, benchmark={"seconds": 3.2}
    )
    code, run = served.call("GET", "/v1/runs/mtr_a", "viewer@example.org")
    assert code == 200
    assert run["status"] == "done" and run["moment_tensor_id"] == "mt9" and run["benchmark"] == {"seconds": 3.2}
    assert run["fits"] == [
        {
            "sid": "FDSN:XX_S0__H_H",
            "component": "Z",
            "start": run["fits"][0]["start"],
            "sample_rate": 2.5,
            "observed": [0.0, 1e-6],
            "synthetic": [0.0, 9e-7],
            "variance_reduction": 81.0,
            "time_shift_s": 0.4,
        }
    ]
    assert served.call("GET", "/v1/runs/mtr_b", "viewer@example.org")[0] == 403
    assert served.call("GET", "/v1/runs/nope", "viewer@example.org")[0] == 404
    code, out = served.call("GET", "/v1/runs", "viewer@example.org")
    assert code == 200 and [r["id"] for r in out["runs"]] == ["mtr_a"]
    code, out = served.call("GET", "/v1/runs", "outsider@example.org")
    assert code == 200 and [r["id"] for r in out["runs"]] == ["mtr_b"]
    assert served.call("DELETE", "/v1/runs/mtr_a", "viewer@example.org")[0] == 405
