"""SDK tests against a local fake server: the requests it sends and how it maps responses. No platform needed."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, ClassVar
from urllib.parse import parse_qs, urlparse

import pytest

from kaldera import (
    AppendResult,
    Client,
    NoData,
    NoDataError,
    PlatformError,
    fdsn_time,
    merge_automatic,
    parse_sid,
    rfc3339,
)


class Handler(BaseHTTPRequestHandler):
    """Records each request and answers with the next queued response."""

    requests: ClassVar[list[dict[str, Any]]] = []
    queued: ClassVar[list[tuple[int, bytes]]] = []

    def _answer(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        Handler.requests.append(
            {
                "method": self.command,
                "path": urlparse(self.path).path,
                "query": parse_qs(urlparse(self.path).query),
                "headers": dict(self.headers),
                "body": self.rfile.read(length) if length else b"",
            }
        )
        code, body = Handler.queued.pop(0) if Handler.queued else (200, b"{}")
        self.send_response(code)
        self.end_headers()
        if code != 204:
            self.wfile.write(body)

    do_GET = _answer  # noqa: N815 (the name http.server calls)
    do_POST = _answer  # noqa: N815
    do_PUT = _answer  # noqa: N815

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def server() -> Iterator[str]:
    Handler.requests.clear()
    Handler.queued.clear()
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def client(url: str) -> Client:
    return Client(fdsn_url=url, ingest_url=url, events_url=url, token="tok", producer="rsam", timeout=5)


def test_time_formats() -> None:
    aware = datetime(2026, 11, 28, 7, 0, 0, tzinfo=timezone(timedelta(hours=7)))  # 07:00 in Main City
    assert fdsn_time(aware) == "2026-11-28T00:00:00.000000"
    assert fdsn_time("2026-11-28T00:00:00Z") == "2026-11-28T00:00:00.000000"
    assert fdsn_time(datetime(2026, 11, 28)) == "2026-11-28T00:00:00.000000"  # naive means UTC
    assert rfc3339(aware) == "2026-11-28T00:00:00Z"
    with pytest.raises(TypeError):
        fdsn_time(12345)  # type: ignore[arg-type]


def test_waveforms_request(server: str) -> None:
    Handler.queued.append((200, b"MSEED"))
    data = client(server).get_waveforms_bytes("XX", "ST01", "", "HHZ", "2026-11-28T00:00:00Z", "2026-11-28T00:10:00Z")
    assert data == b"MSEED"
    r = Handler.requests[0]
    assert r["path"] == "/fdsnws/dataselect/1/query"
    assert r["query"]["location"] == ["--"]  # an empty location code is sent as FDSN's --
    assert r["query"]["format"] == ["miniseed"]
    assert r["headers"]["Authorization"] == "Bearer tok"


def test_no_data_and_errors(server: str) -> None:
    c = client(server)
    Handler.queued.append((204, b""))
    with pytest.raises(NoDataError):
        c.get_stations_xml(network="XX")
    assert NoData is NoDataError  # the earlier name still works
    Handler.queued.append((404, b"Error 404: Not Found\n\nno data"))
    with pytest.raises(NoDataError):
        c.get_stations_xml(network="XX")
    Handler.queued.append((403, b"forbidden"))
    with pytest.raises(PlatformError) as exc:
        c.get_stations_xml(network="XX")
    assert exc.value.status == 403


def test_append(server: str) -> None:
    c = client(server)
    Handler.queued.append((200, json.dumps({"accepted": 1, "rejected": 0}).encode()))
    res = c.append("FDSN:XX_ST01_RS_U_X_Z", datetime(2026, 11, 28, tzinfo=timezone.utc), 1 / 60, [1, 2, 3])
    assert res == AppendResult(accepted=1, rejected=0)
    r = Handler.requests[0]
    assert r["path"] == "/v1/streams:append"
    assert r["headers"]["X-Producer-Id"] == "rsam"
    assert json.loads(r["body"]) == {
        "sid": "FDSN:XX_ST01_RS_U_X_Z",
        "start": "2026-11-28T00:00:00Z",
        "sample_rate": 1 / 60,
        "samples": [1, 2, 3],
    }
    Handler.queued.append((200, json.dumps({"accepted": 0, "rejected": 1}).encode()))
    with pytest.raises(PlatformError, match="dead-lettered"):
        c.append("FDSN:XX_ST01_RS_U_X_Z", "2026-11-28T00:00:00Z", 1 / 60, [1])
    with pytest.raises(ValueError, match="producer"):
        Client(fdsn_url=server, ingest_url=server, token="t", producer="").append("x", "2026-11-28T00:00:00Z", 1, [1])


def test_parse_sid() -> None:
    assert parse_sid("FDSN:XX_ST01_00_H_H_Z") == ("XX", "ST01", "00", "HHZ")
    assert parse_sid("FDSN:XX_STN01__E_H_Z") == ("XX", "STN01", "", "EHZ")
    for bad in ("XX.ST01.00.HHZ", "FDSN:XX_ST01_HHZ"):
        with pytest.raises(ValueError):
            parse_sid(bad)


def test_list_events_follows_pages(server: str) -> None:
    Handler.queued.append((200, json.dumps({"events": [{"id": "a"}, {"id": "b"}], "next": "CUR"}).encode()))
    Handler.queued.append((200, json.dumps({"events": [{"id": "c"}], "next": ""}).encode()))
    evs = client(server).list_events("volcano1", "2026-11-28T00:00:00Z", "2026-11-29T00:00:00Z", types=["VTA", "VTB"])
    assert [e["id"] for e in evs] == ["a", "b", "c"]
    first, second = Handler.requests
    assert first["path"] == "/v1/events"
    assert first["query"]["type"] == ["VTA,VTB"]
    assert first["query"]["start"] == ["2026-11-28T00:00:00Z"]
    assert "before" not in first["query"]
    assert second["query"]["before"] == ["CUR"]


def test_catalogues(server: str) -> None:
    Handler.queued.append((200, json.dumps({"events": [], "next": ""}).encode()))
    client(server).list_events("volcano1", "2026-11-28T00:00:00Z", "2026-11-29T00:00:00Z")
    Handler.queued.append((200, json.dumps({"events": [], "next": ""}).encode()))
    client(server).list_events("volcano1", "2026-11-28T00:00:00Z", "2026-11-29T00:00:00Z", catalogue="study")
    old, new = Handler.requests
    assert "catalogue" not in old["query"] and new["query"]["catalogue"] == ["study"]
    Handler.requests.clear()
    Handler.queued.append((201, json.dumps({"created": ["n1", "n2"]}).encode()))
    ids = client(server).copy_to_catalogue(
        "study", from_catalogue="main", filter={"start": "2026-11-20T00:00:00+07:00", "end": "2026-11-21T00:00:00Z"}
    )
    r = Handler.requests[0]
    assert ids == ["n1", "n2"] and (r["method"], r["path"]) == ("POST", "/v1/catalogues/study/copy")
    assert json.loads(r["body"]) == {
        "from_catalogue": "main",
        "filter": {"start": "2026-11-19T17:00:00Z", "end": "2026-11-21T00:00:00Z"},
    }


def test_measurements(server: str) -> None:
    Handler.queued.append((200, json.dumps({"id": "e1", "magnitude": 1.5}).encode()))
    ev = client(server).put_measurements("e1", {"based_on_version": 2, "amplitudes": []})
    assert ev["magnitude"] == 1.5
    r = Handler.requests[0]
    assert r["method"] == "PUT"
    assert r["path"] == "/v1/events/e1/measurements"
    assert json.loads(r["body"])["based_on_version"] == 2
    Handler.queued.append((409, b'{"error":"stale"}'))
    with pytest.raises(PlatformError) as err:
        client(server).put_measurements("e1", {"based_on_version": 1})
    assert err.value.status == 409


def test_set_classification(server: str) -> None:
    Handler.queued.append((200, json.dumps({"id": "e1", "classification": {"suggested_type": "VTA"}}).encode()))
    ev = client(server).set_classification(
        "e1", 3, "VTA", 0.9, probabilities={"VTA": 0.9}, features={"peak_hz": 7.5}, signal_class="vt"
    )
    assert ev["classification"]["suggested_type"] == "VTA"
    r = Handler.requests[0]
    assert (r["method"], r["path"]) == ("PUT", "/v1/events/e1/classification")
    body = json.loads(r["body"])
    assert body == {
        "based_on_version": 3,
        "suggested_type": "VTA",
        "confidence": 0.9,
        "probabilities": {"VTA": 0.9},
        "signal_class": "vt",
        "features": {"peak_hz": 7.5},
        "method": "rules",
        "model": "",
    }
    Handler.queued.append((409, b'{"error":"stale"}'))
    with pytest.raises(PlatformError) as err:
        client(server).set_classification("e1", 2, "VTA", 0.9)
    assert err.value.status == 409


def test_seismicity_statistics(server: str) -> None:
    Handler.queued.append((200, json.dumps({"b": 1.02, "mc": 1.2}).encode()))
    st = client(server).seismicity_statistics(
        "volcano1", "2026-11-01T00:00:00Z", "2026-11-29T00:00:00Z", types=["VTA", "VTB"], magnitude_type="Md"
    )
    assert st["b"] == 1.02
    r = Handler.requests[0]
    assert r["path"] == "/v1/seismicity/statistics"
    assert r["query"]["type"] == ["VTA", "VTB"]
    assert r["query"]["magnitude_type"] == ["Md"]
    assert r["query"]["window"] == ["100"]


def test_event_changes(server: str) -> None:
    body = b': connected\n\nevent: create\ndata: {"id":"e1"}\n\n: ping\n\nevent: measure\ndata: {"id":"e1",\n'
    body += b'event: update\ndata: {"id":"e2"}\n\n'
    Handler.queued.append((200, body.replace(b'{"id":"e1",\n', b'{"id":"e1"}\n\n')))
    got = list(client(server).event_changes("volcano1"))
    assert got == [("create", {"id": "e1"}), ("measure", {"id": "e1"}), ("update", {"id": "e2"})]
    assert Handler.requests[0]["query"]["volcano"] == ["volcano1"]


def auto(t: str, dur: float, method: str, picks: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "id": "e1",
        "version": 2,
        "volcano": "volcano1",
        "time": t,
        "duration_s": dur,
        "type": "AUTO",
        "method": method,
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
        "note": method,
        "picks": picks,
    }


def test_merge_automatic() -> None:
    sta = auto(
        "2026-11-28T01:00:01Z",
        12,
        "stalta-v1",
        [
            {"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P", "time": "2026-11-28T01:00:01Z"},
            {"sid": "FDSN:XX_ST02_00_H_H_Z", "phase": "P", "time": "2026-11-28T01:00:01.5Z"},
        ],
    )
    ml = auto(
        "2026-11-28T01:00:00.4Z",
        6,
        "phasenet-instance-v1",
        [
            {"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P", "time": "2026-11-28T01:00:00.4Z", "uncertainty_s": 0.2},
            {"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "S", "time": "2026-11-28T01:00:02Z", "uncertainty_s": 0.3},
        ],
    )
    m = merge_automatic(sta, ml)
    assert m["time"] == "2026-11-28T01:00:00.400000Z"
    assert m["duration_s"] == 12.6  # the union of both windows
    assert m["method"] == "phasenet-instance-v1+stalta-v1"
    by = {(p["sid"][8:12], p["phase"]): p for p in m["picks"]}
    assert by[("ST01", "P")]["uncertainty_s"] == 0.2  # the ML pick replaced the STA/LTA one
    assert ("ST02", "P") in by and ("ST01", "S") in by
    assert m["first_station"] == "FDSN:XX_ST01_00_H_H_Z"
    assert merge_automatic(m, ml)["method"] == m["method"]  # merging again changes nothing


def test_signal(server: str) -> None:
    c = Client(token="t", alarms_url=server)
    Handler.queued.append((200, json.dumps({"alarm": {"id": "al-1"}}).encode()))
    Handler.queued.append((200, json.dumps({"alarm": None}).encode()))
    assert c.signal({"key": "k", "state": "raise", "severity": "low", "title": "x"}) == {"id": "al-1"}
    assert c.signal({"key": "k", "state": "clear"}) is None
    assert [(r["method"], r["path"]) for r in Handler.requests] == [("POST", "/v1/signals")] * 2


def test_post_automatic_keeps_a_swarms_events_apart(server: str) -> None:
    def post(existing: list[dict[str, object]], separate: bool) -> tuple[str, str]:
        """An STA/LTA event starting at 01:00:09; what happened, and the path written to."""
        Handler.requests.clear()
        Handler.queued.append((200, json.dumps({"events": existing, "next": ""}).encode()))
        Handler.queued.append((200, json.dumps({"id": "new"}).encode()))
        what, _ = client(server).post_automatic(auto("2026-11-28T01:00:09Z", 12, "stalta-v1", []), separate=separate)
        return what, Handler.requests[1]["path"]

    before = auto("2026-11-28T01:00:00Z", 9, "phasenet-instance-v1+stalta-v1", [])
    ml = {**auto("2026-11-28T01:00:08.6Z", 15, "phasenet-instance-v1", []), "id": "e9"}
    same = {**auto("2026-11-28T01:00:09.1Z", 12, "stalta-v1", []), "id": "e9"}
    assert post([before], separate=False) == ("merged", "/v1/events/e1")
    assert post([before], separate=True)[0] == "created"
    assert post([before, ml], separate=True) == ("merged", "/v1/events/e9")  # the other detector's own view of it
    assert post([before, same], separate=True) == ("merged", "/v1/events/e9")  # posted already, by another replica
    assert post([before, ml], separate=False) == ("merged", "/v1/events/e9")  # the nearest, not the first listed


def test_post_automatic(server: str) -> None:
    existing = auto("2026-11-28T01:00:01Z", 12, "stalta-v1", [])
    # An overlapping automatic event: merged with If-Match.
    Handler.queued.append((200, json.dumps({"events": [existing], "next": ""}).encode()))
    Handler.queued.append((200, json.dumps({**existing, "version": 3}).encode()))
    what, _ = client(server).post_automatic(auto("2026-11-28T01:00:05Z", 5, "phasenet-instance-v1", []))
    assert what == "merged"
    put = Handler.requests[1]
    assert put["method"] == "PUT" and put["path"] == "/v1/events/e1" and put["headers"]["If-Match"] == '"2"'
    assert Handler.requests[0]["query"]["mode"] == ["automatic"]
    # Nothing near: created.
    Handler.requests.clear()
    Handler.queued.append(
        (200, json.dumps({"events": [auto("2026-11-28T02:00:00Z", 5, "x", [])], "next": ""}).encode())
    )
    Handler.queued.append((201, json.dumps({"id": "e2"}).encode()))
    what, ev = client(server).post_automatic(auto("2026-11-28T01:00:05Z", 5, "phasenet-instance-v1", []))
    assert what == "created" and ev["id"] == "e2" and Handler.requests[1]["method"] == "POST"
