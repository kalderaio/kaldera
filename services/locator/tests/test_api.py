"""The locator's HTTP API: who may locate, the request's shape, and what it answers."""

from __future__ import annotations

import json
import urllib.parse
from typing import Any

import pytest
from kaldera import PlatformError
from kaldera.service.authz import Authorizer

from locator.api import Api, parse_request
from locator.locate import Pick
from locator.trial import Options, TrialError

EID = "0b6f3c1e-8a4d-4b8e-9b1a-2f6c1d9e7a10"
EVENT = {
    "id": EID,
    "catalogue": "study",
    "volcano": "v1",
    "version": 4,
    "picks": [
        {"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P", "time": "2026-11-28T01:00:01Z"},
        {"sid": "FDSN:XX_ST02_00_H_H_Z", "phase": "S", "time": "2026-11-28T01:00:02.5Z"},
    ],
}
RESOURCE = f"//events.openkaldera.org/catalogues/study/events/{EID}"


class Iam:
    def __init__(self, allowed: bool = True, status: int = 200) -> None:
        self.allowed, self.status = allowed, status
        self.asked: list[tuple[str, str, str]] = []

    def __call__(self, url: str, token: str) -> tuple[int, bytes]:
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
        self.asked.append((q["resource"][0], q["permission"][0], token))
        body = {"results": [{"resource": q["resource"][0], "permission": q["permission"][0], "allowed": self.allowed}]}
        return self.status, json.dumps(body).encode()


def api(iam: Iam, located: list[Any], fail: Exception | None = None) -> Api:
    def get_event(eid: str) -> dict[str, Any]:
        if eid != EID:
            raise PlatformError(404, "no such event")
        return EVENT

    def locate(ev: Any, picks: list[Pick], weight: Any, options: Options) -> dict[str, Any]:
        if fail:
            raise fail
        located.append((picks, weight, options))
        return {"origin": {"depth_km": 1.0}, "arrivals": [], "options": {}, "warnings": []}

    return Api(Authorizer("http://iam", fetch=iam), get_event, locate)


PATH = f"/v1/events/{EID}/locate"


def test_locates_with_the_callers_picks_and_options() -> None:
    iam, located = Iam(), list[Any]()
    body = {
        "picks": [
            {"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P", "time": "2026-11-28T01:00:01Z", "weight": 0},
            {"sid": "FDSN:XX_ST03_00_H_H_Z", "phase": "S", "time": "2026-11-28T01:00:03Z", "uncertainty_s": 0.2},
        ],
        "model": "faster",
        "depth_km": 2.5,
    }
    status, out = api(iam, located).handle("POST", PATH, "Bearer tok", body)
    assert status == 200 and out["based_on_version"] == 4 and out["event_id"] == EID and out["origin"]["depth_km"] == 1
    assert iam.asked == [(RESOURCE, "events.events.update", "tok")]
    picks, weight, options = located[0]
    assert [p.station for p in picks] == ["XX_ST01", "XX_ST03"] and picks[1].sigma == 0.2
    assert weight == {("XX_ST01", "P"): 0.0, ("XX_ST03", "S"): 1.0}
    assert options == Options(model="faster", depth_km=2.5)


def test_the_events_own_picks_by_default() -> None:
    picks, weight, options = parse_request({}, EVENT)
    assert len(picks) == 2 and weight == {} and options == Options()


@pytest.mark.parametrize(
    ("iam", "auth", "path", "body", "want"),
    [
        (Iam(), None, PATH, {}, 401),
        (Iam(allowed=False), "Bearer t", PATH, {}, 403),
        (Iam(status=500), "Bearer t", PATH, {}, 503),
        (Iam(), "Bearer t", "/v1/events/0b6f3c1e-8a4d-4b8e-9b1a-000000000000/locate", {}, 404),
        (Iam(), "Bearer t", "/v1/nothing", {}, 404),
        (Iam(), "Bearer t", PATH, {"picks": [{"sid": "x"}]}, 400),
        (Iam(), "Bearer t", PATH, {"depth_km": "deep"}, 400),
        (Iam(), "Bearer t", PATH, [], 400),
    ],
)
def test_refusals(iam: Iam, auth: str | None, path: str, body: Any, want: int) -> None:
    status, _ = api(iam, []).handle("POST", path, auth, body)
    assert status == want


def test_a_location_that_cannot_be_made() -> None:
    status, out = api(Iam(), [], TrialError("needs at least 4 phases")).handle("POST", PATH, "Bearer t", {})
    assert status == 422 and "4 phases" in out["error"]
    assert api(Iam(), []).handle("GET", PATH, "Bearer t", None)[0] == 405
