"""Each volcano's network as settings: validation, the seed, versions, and a fleet that follows changes."""

from __future__ import annotations

import json
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from conftest import NETWORK, REGISTRY
from kaldera.service.http import ApiError

from deformation.compute import Engine
from deformation.fleet import Fleet
from deformation.settings import Conflict, Invalid, MemorySettings, check_unique, seed, validate
from deformation.store import MemoryStore, ModelRow


def seed_doc() -> dict[str, Any]:
    doc: dict[str, Any] = json.loads(NETWORK.read_text())["scopes"]["volcano1"]
    return doc


def test_seed_validates_and_writes_once() -> None:
    s = MemorySettings()
    assert seed(s, NETWORK) and set(s.current()) == {"volcano1"}
    assert not seed(s, NETWORK)
    assert not seed(MemorySettings(), Path("/nonexistent.json"))


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (lambda d: d.update(stations=[]), "at least one station"),
        (lambda d: d.update(colour="red"), "unknown fields"),
        (lambda d: d.update(reference="NOPE"), "reference"),
        (lambda d: d["stations"][0].update(role="spare"), "role"),
        (lambda d: d["stations"][0].pop("site_id"), "site_id"),
        (lambda d: d["edm"].append(deepcopy(d["edm"][0])), "unique"),
    ],
)
def test_validation_refuses(change: Any, message: str) -> None:
    d = seed_doc()
    change(d)
    with pytest.raises(Invalid, match=message):
        validate("volcano1", d)


def test_codes_are_unique_across_volcanoes() -> None:
    d = seed_doc()
    with pytest.raises(Invalid, match="already belong to volcano1"):
        check_unique("othervolcano", d, {"volcano1": d})


def test_versions_conflict() -> None:
    s = MemorySettings()
    s.write([("volcano1", 0, seed_doc())], "a", "")
    with pytest.raises(Conflict):
        s.write([("volcano1", 0, seed_doc())], "b", "")
    assert [e.version for e in s.history("volcano1")] == [1]


def test_fleet_follows_settings() -> None:
    s = MemorySettings()
    seed(s, NETWORK)
    registry = json.loads(REGISTRY.read_text())
    store = MemoryStore()
    fleet = Fleet(s, lambda net: Engine(net, store), registry=lambda: registry)
    fleet.reload(fetch_registry=True)
    assert fleet.ids() == ["volcano1"] and len(fleet.get(None).net.stations) == 7

    d = seed_doc()
    d["stations"] = [x for x in d["stations"] if x["code"] != "ST06"]
    d["tilt"] = [x for x in d["tilt"] if x["station"] != "ST06"]
    s.write([("volcano1", 1, validate("volcano1", d))], "reviewer", "ST06 decommissioned")
    second = {"reference": "K1", "stations": [{"code": "K1", "role": "reference", "lon": 112.3, "lat": -7.93}]}
    s.write(
        [("othervolcano", 0, validate("othervolcano", second | {"summit": {"lon": 112.308, "lat": -7.93}}))],
        "reviewer",
        "",
    )
    fleet.reload()
    assert fleet.ids() == ["othervolcano", "volcano1"]
    assert fleet.get("volcano1").net.station("ST06") is None
    with pytest.raises(ApiError):
        fleet.get("nowhere")


def test_settings_api_put_import_and_rollback() -> None:
    from kaldera.service.authz import Caller
    from kaldera.service.http import Request

    from deformation.api import Api

    s = MemorySettings()
    seed(s, NETWORK)
    store = MemoryStore()
    fleet = Fleet(s, lambda net: Engine(net, store), registry=lambda: json.loads(REGISTRY.read_text()))
    fleet.reload(fetch_registry=True)
    api = Api(fleet, store, s)

    def call(method: str, path: str, body: Any = None, query: str = "") -> Any:
        m = api.match(method, path)
        assert m is not None and not isinstance(m, str)
        perm, handler, params = m
        assert perm.startswith("deformation.settings.")
        q = {k: [v] for k, v in (p.split("=") for p in query.split("&") if p)}
        return handler(Request(q, params, body, Caller("user", "reviewer@example.org")))

    d = seed_doc()
    d["stations"][0]["antenna"] = "New choke ring"
    out = call("PUT", "/v1/settings/volcano1", {"version": 1, "doc": d, "note": "antenna swapped"})
    assert out["version"] == 2 and out["updated_by"] == "reviewer@example.org"
    with pytest.raises(ApiError) as e:
        call("PUT", "/v1/settings/volcano1", {"version": 1, "doc": d})
    assert e.value.status == 409
    ex = call("GET", "/v1/settings/export")
    ex["scopes"]["volcano1"]["stations"][0]["antenna"] = "Back"
    dry = call("POST", "/v1/settings/import", ex, "dry_run=true")
    assert not dry["applied"] and dry["scopes"][0]["changes"] == [
        {"path": "stations[0].antenna", "old": "New choke ring", "new": "Back"}
    ]
    back = call("POST", "/v1/settings/volcano1/rollback", {"to": 1, "version": 2})
    assert back["version"] == 3 and back["doc"] == seed_doc()
    assert [v["version"] for v in call("GET", "/v1/settings/volcano1/history")["versions"]] == [3, 2, 1]


def test_events_and_models_belong_to_their_volcano() -> None:
    from kaldera.service.authz import Caller
    from kaldera.service.http import Request

    from deformation.api import Api

    s = MemorySettings()
    seed(s, NETWORK)
    second = {"reference": "K1", "stations": [{"code": "K1", "role": "reference", "lon": 112.3, "lat": -7.93}]}
    s.write(
        [("othervolcano", 0, validate("othervolcano", second | {"summit": {"lon": 112.308, "lat": -7.93}}))],
        "reviewer",
        "",
    )
    store = MemoryStore()
    fleet = Fleet(s, lambda net: Engine(net, store), registry=lambda: json.loads(REGISTRY.read_text()))
    fleet.reload(fetch_registry=True)
    api = Api(fleet, store, s)

    def call(method: str, path: str, volcano: str, body: Any = None) -> Any:
        m = api.match(method, path)
        assert m is not None and not isinstance(m, str)
        _, handler, params = m
        return handler(Request({"volcano": [volcano]}, params, body, Caller("user", "reviewer@example.org")))

    ev = call(
        "POST", "/v1/events", "othervolcano", {"kind": "other", "at": "2026-01-01T00:00:00Z", "title": "K1 visit"}
    )
    assert ev["volcano"] == "othervolcano"
    assert [e["id"] for e in call("GET", "/v1/events", "othervolcano")["events"]] == [ev["id"]]
    assert call("GET", "/v1/events", "volcano1")["events"] == []
    for method, body in (("PATCH", {"title": "x"}), ("DELETE", None)):
        with pytest.raises(ApiError) as e:
            call(method, f"/v1/events/{ev['id']}", "volcano1", body)
        assert e.value.status == 404
    with pytest.raises(ApiError, match="unknown stations: ST01"):
        call(
            "POST",
            "/v1/events",
            "othervolcano",
            {"kind": "other", "at": "2026-01-01T00:00:00Z", "title": "x"} | {"stations": ["ST01"]},
        )

    at = datetime.fromtimestamp(fleet.get("volcano1").now(), timezone.utc)
    store.put_model(
        ModelRow("m1", {"source": {"dv_m3_per_yr": 1}}, "Volcano 1", "", False, at, "volcano1"), "a", "model.run"
    )
    store.put_model(
        ModelRow("k1", {"source": {"dv_m3_per_yr": 2}}, "Other Volcano", "", False, at, "othervolcano"),
        "a",
        "model.run",
    )
    call("POST", "/v1/models/m1/prefer", "volcano1")
    call("POST", "/v1/models/k1/prefer", "othervolcano")
    assert [(m["title"], m["preferred"]) for m in call("GET", "/v1/models", "othervolcano")["models"]] == [
        ("Other Volcano", True)
    ]
    assert [(m["title"], m["preferred"]) for m in call("GET", "/v1/models", "volcano1")["models"]] == [
        ("Volcano 1", True)
    ]
    with pytest.raises(ApiError) as e:
        call("POST", "/v1/models/k1/prefer", "volcano1")
    assert e.value.status == 404

    assert call("GET", "/v1/tilt/stations", "othervolcano")["stations"] == []
    assert [t["station"] for t in call("GET", "/v1/tilt/stations", "volcano1")["stations"]] == ["ST01", "ST03"]
    tilt = api.match("GET", "/v1/tilt/series")
    assert tilt is not None and not isinstance(tilt, str)
    with pytest.raises(ApiError) as e:
        tilt[1](
            Request(
                {"volcano": ["othervolcano"], "station": ["ST01"]}, {}, None, Caller("user", "reviewer@example.org")
            )
        )
    assert e.value.status == 404
