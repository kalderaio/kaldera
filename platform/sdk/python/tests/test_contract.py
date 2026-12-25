"""Every request the SDK can make is in the OpenAPI spec of the service it goes to: path, method and query parameters.

Each public Client method runs once with no network: urlopen is replaced, so the requests are recorded as sent.
A method added without a case below fails test_every_public_method_is_checked.
"""

from __future__ import annotations

import io
import re
import sys
import types
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest

from kaldera import Client

yaml = pytest.importorskip("yaml")

SPECS = Path(__file__).resolve().parents[4] / "contracts" / "openapi"
BASES = {
    "http://fdsn.test": "fdsnws.yaml",
    "http://ingest.test": "platform.yaml",
    "http://events.test": "events.yaml",
    "http://data.test": "platform.yaml",
    "http://registry.test": "registry.yaml",
    "http://health.test": "health.yaml",
    "http://alarms.test": "alarms.yaml",
}
T0 = datetime(2026, 11, 29, 10, tzinfo=timezone.utc)
T1 = datetime(2026, 11, 29, 11, tzinfo=timezone.utc)
EVENT = {
    "id": "e1",
    "version": 1,
    "time": "2026-11-29T10:00:00Z",
    "duration_s": 20,
    "volcano": "volcano1",
    "type": "VTA",
    "status": "automatic",
    "picks": [],
}

CASES: dict[str, Callable[[Client], Any]] = {
    "get_waveforms_bytes": lambda c: c.get_waveforms_bytes("XX", "ST01", "00", "HHZ", T0, T1),
    "get_waveforms": lambda c: c.get_waveforms("XX", "ST01", "00", "HHZ", T0, T1),
    "get_waveforms_bulk": lambda c: c.get_waveforms_bulk([("XX", "ST01", "00", "HHZ", T0, T1)]),
    "get_stations_xml": lambda c: c.get_stations_xml(level="channel", network="XX", starttime=T0),
    "get_stations": lambda c: c.get_stations(network="XX"),
    "append": lambda c: c.append("FDSN:XX_ST01_RS_U_X_Z", T0, 1 / 60, [1, 2]),
    "volcanoes": lambda c: c.volcanoes(),
    "list_events": lambda c: c.list_events(
        "volcano1", T0, T1, types=["VTA"], status=["automatic"], mode="x", catalogue="study"
    ),
    "get_event": lambda c: c.get_event("e1"),
    "create_event": lambda c: c.create_event(EVENT),
    "update_event": lambda c: c.update_event("e1", 1, EVENT),
    "delete_event": lambda c: c.delete_event("e1", 1),
    "post_automatic": lambda c: c.post_automatic(EVENT),
    "put_origin": lambda c: c.put_origin("e1", {"latitude": -7.5}),
    "post_picks": lambda c: c.post_picks("volcano1", [{"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P", "time": "x"}]),
    "list_picks": lambda c: c.list_picks("volcano1", T0, T1, state="unassociated", sid="FDSN:XX", catalogue="study"),
    "put_moment_tensor": lambda c: c.put_moment_tensor("e1", {"origin_id": "o1", "mw": 2.9}),
    "hypocenters": lambda c: c.hypocenters("volcano1", T0, T1, origin="absolute", origins="all", catalogue="study"),
    "put_measurements": lambda c: c.put_measurements("e1", {"magnitudes": []}),
    "set_classification": lambda c: c.set_classification("e1", 1, "VTA", 0.8, features={"peak_hz": 7.0}),
    "seismicity_statistics": lambda c: c.seismicity_statistics(
        "volcano1", T0, T1, types=["VTA"], magnitude_type="Md", catalogue="study"
    ),
    "event_changes": lambda c: list(c.event_changes(volcano="volcano1", catalogue="*")),
    "catalogues": lambda c: c.catalogues(archived=True),
    "copy_to_catalogue": lambda c: c.copy_to_catalogue(
        "study", from_catalogue="main", filter={"start": T0, "end": T1, "types": ["VTA"]}
    ),
    "propose_event": lambda c: c.propose_event("e1", note="better picks"),
    "observations": lambda c: c.observations("ST01", "so2", T0, T1),
    "export_observations": lambda c: c.export_observations("ST01", "so2", T0, T1),
    "segment_streams": lambda c: c.segment_streams(["image"]),
    "segments": lambda c: list(c.segments(["FDSN:XX_ST01_CM_Y_I_V"], T0, T1, order="desc")),
    "segment_content": lambda c: c.segment_content("FDSN:XX_ST01_CM_Y_I_V", "ab", thumbnail=True),
    "segment_usage": lambda c: c.segment_usage("FDSN:XX_ST01_CM_Y_I_V", T0, T1, bucket_s=86400),
    "segment_completeness": lambda c: c.segment_completeness("FDSN:XX_ST01_CM_Y_I_V", T0, T1),
    "network": lambda c: c.network(),
    "signal": lambda c: c.signal({"key": "swarm:volcano1", "state": "raise", "severity": "high", "title": "Swarm"}),
    "report_heartbeat": lambda c: c.report_heartbeat("rsam-0", T0, {"release": "1.4.0", "commit": "", "inputs": ""}),
}


class FakeResponse(io.BytesIO):
    status = 200


def answer(path: str) -> bytes:
    """Just enough of each answer for the SDK to finish the call."""
    if path.endswith("/stream"):
        return b"event: update\ndata: {}\n\n"
    if path == "/v1/volcanoes":
        return b'{"volcanoes": []}'
    if path == "/v1/catalogues":
        return b'{"catalogues": []}'
    if path.endswith("/copy"):
        return b'{"created": []}'
    if path == "/v1/picks":
        return b'{"picks": []}'
    if path == "/v1/hypocenters":
        return b'{"rows": []}'
    if path == "/v1/events" or path.startswith("/v1/events?"):
        return b'{"events": [], "next": ""}'
    if path.startswith("/v1/events"):
        return b'{"id": "e1", "version": 2, "time": "2026-11-29T10:00:00Z", "picks": []}'
    if path == "/v1/signals":
        return b'{"alarm": null}'
    if path == "/v1/streams:append":
        return b'{"accepted": 2, "rejected": 0}'
    if path.startswith("/v1/") and not path.endswith("/content") and not path.endswith("/export"):
        return b"{}"
    return b"\x00"


@pytest.fixture
def recorded(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[tuple[str, str]]]:
    calls: list[tuple[str, str]] = []

    def urlopen(req: urllib.request.Request, timeout: float = 0) -> FakeResponse:
        calls.append((req.get_method(), req.full_url))
        return FakeResponse(answer(urllib.parse.urlsplit(req.full_url).path))

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    fake = types.ModuleType("obspy")
    fake.read = lambda *a, **k: None  # type: ignore[attr-defined]
    fake.read_inventory = lambda *a, **k: None  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "obspy", fake)
    yield calls


def client() -> Client:
    return Client(
        fdsn_url="http://fdsn.test",
        ingest_url="http://ingest.test",
        events_url="http://events.test",
        data_url="http://data.test",
        registry_url="http://registry.test",
        health_url="http://health.test",
        alarms_url="http://alarms.test",
        token="tok",
        producer="rsam",
    )


def load(name: str) -> dict[str, Any]:
    spec: dict[str, Any] = yaml.safe_load((SPECS / name).read_text())
    return spec


def resolve(spec: dict[str, Any], p: dict[str, Any]) -> dict[str, Any]:
    while "$ref" in p:
        node: Any = spec
        for part in p["$ref"].lstrip("#/").split("/"):
            node = node[part]
        p = node
    return p


def operation(spec: dict[str, Any], method: str, path: str) -> tuple[str, dict[str, Any]] | None:
    for template, ops in spec["paths"].items():
        pattern = "^" + re.sub(r"\\\{[^}]+\\\}", "[^/]+", re.escape(template)) + "$"
        if re.match(pattern, path) and method.lower() in ops:
            params = [resolve(spec, p) for p in ops.get("parameters", []) + ops[method.lower()].get("parameters", [])]
            return template, {"params": {p["name"] for p in params if p.get("in") == "query"}}
    return None


@pytest.mark.parametrize("name", sorted(CASES))
def test_request_is_in_the_spec(name: str, recorded: list[tuple[str, str]]) -> None:
    CASES[name](client())
    assert recorded, f"{name} sent no request"
    for method, url in recorded:
        parts = urllib.parse.urlsplit(url)
        spec_name = BASES[f"{parts.scheme}://{parts.netloc}"]
        found = operation(load(spec_name), method, parts.path)
        assert found, f"{name}: {method} {parts.path} is not in {spec_name}"
        template, op = found
        sent = set(urllib.parse.parse_qs(parts.query, keep_blank_values=True))
        unknown = sent - op["params"]
        assert not unknown, f"{name}: {method} {template} sends {sorted(unknown)}, not declared in {spec_name}"


def test_every_public_method_is_checked() -> None:
    public = {n for n in dir(Client) if not n.startswith("_") and callable(getattr(Client, n))}
    assert public == set(CASES), f"add cases for {sorted(public - set(CASES))}, drop {sorted(set(CASES) - public)}"
