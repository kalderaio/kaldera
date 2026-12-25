from __future__ import annotations

import io
import json
import os
import socketserver
import tempfile
import threading
import time
from collections.abc import Iterator
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler
from typing import Any, ClassVar

import pytest

from kaldera_edge import AgentError, Batcher, Client, Observation, Segment, rfc3339


class Agent(BaseHTTPRequestHandler):
    """A fake agent: records requests, refuses unknown channels, and answers 503 while down."""

    seen: ClassVar[list[dict[str, Any]]] = []
    down: ClassVar[bool] = False

    def address_string(self) -> str:
        return "agent"

    def _body(self) -> bytes:
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            out = b""
            while True:
                size = int(self.rfile.readline().strip(), 16)
                if size == 0:
                    self.rfile.readline()
                    return out
                out += self.rfile.read(size)
                self.rfile.readline()
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def _send(self, status: int, body: object = None) -> None:
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if Agent.down:
            return self._send(503, {"error": "restarting", "retryable": True})
        return self._send(
            200, {"station_id": "ST09", "agent_version": "0.1.0", "channels": [{"id": "so2", "unit": "ppm"}]}
        )

    def do_POST(self) -> None:
        body = self._body()
        if Agent.down:
            return self._send(503, {"error": "restarting", "retryable": True})
        Agent.seen.append({"path": self.path, "headers": dict(self.headers), "body": body})
        if self.path == "/v1/observations":
            obs = json.loads(body)["observations"]
            if any(o["channel"] == "nope" for o in obs):
                return self._send(422, {"error": "not registered for nope", "retryable": False})
            return self._send(200, {"accepted": len(obs)})
        if self.path == "/v1/segments":
            return self._send(202, {"status": "queued"})
        return self._send(204)

    def log_message(self, *args: object) -> None:
        pass


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


@pytest.fixture
def agent() -> Iterator[str]:
    Agent.seen.clear()
    Agent.down = False
    d = tempfile.mkdtemp(prefix="kal", dir="/tmp")
    path = os.path.join(d, "a.sock")
    srv = Server(path, Agent)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield path
    srv.shutdown()
    srv.server_close()
    os.remove(path)
    os.rmdir(d)


T0 = datetime(2026, 11, 29, 10, 15, tzinfo=timezone.utc)


def test_rfc3339() -> None:
    assert rfc3339(T0) == "2026-11-29T10:15:00.000000Z"
    assert rfc3339(datetime(2026, 11, 29, 10, 15)) == "2026-11-29T10:15:00.000000Z"


def test_client(agent: str) -> None:
    c = Client(agent, timeout=5)
    st = c.station()
    assert st.station_id == "ST09" and st.channels[0].unit == "ppm"
    assert c.observe([Observation("so2", T0, 0.4), Observation("so2", T0, 0.5, seq=9)]) == 2
    sent = json.loads(Agent.seen[0]["body"])["observations"]
    assert sent[0] == {"channel": "so2", "time": "2026-11-29T10:15:00.000000Z", "value": 0.4} and sent[1]["seq"] == 9

    with pytest.raises(AgentError) as e:
        c.observe([Observation("nope", T0, 1)])
    assert (e.value.status, e.value.retryable) == (422, False)
    with pytest.raises(AgentError) as e:
        c.observe([Observation("so2", T0, float("nan"))])
    assert not e.value.retryable


def test_segment_streams_a_file(agent: str) -> None:
    data = bytes(i % 251 for i in range(300_000))
    Client(agent).put_segment(Segment("FDSN:XX_ST09_SP_Y_S_P", T0, T0.replace(minute=20)), io.BytesIO(data))
    req = Agent.seen[-1]
    assert req["body"] == data
    assert req["headers"].get("Transfer-Encoding") == "chunked"
    assert req["headers"]["X-Segment-End"] == "2026-11-29T10:20:00.000000Z"


def test_health_and_unreachable(agent: str) -> None:
    Client(agent).report_health("so2-sensor", ok=False, detail="no answer")
    assert json.loads(Agent.seen[-1]["body"]) == {"component": "so2-sensor", "ok": False, "detail": "no answer"}
    with pytest.raises(AgentError) as e:
        Client("/tmp/no-such-kaldera-agent.sock").station()
    assert (e.value.status, e.value.retryable) == (0, True)
    Agent.down = True
    with pytest.raises(AgentError) as e:
        Client(agent).station()
    assert e.value.retryable


def test_batcher_keeps_order_while_the_agent_is_away(agent: str) -> None:
    Agent.down = True
    b = Batcher(Client(agent, timeout=5), max_batch=3, interval=0.02)
    b.add(*(Observation("so2", T0, float(i)) for i in range(7)))
    time.sleep(0.2)
    assert b.pending == 7
    Agent.down = False
    deadline = time.monotonic() + 10
    while b.pending and time.monotonic() < deadline:
        time.sleep(0.02)
    b.close()
    stored = [json.loads(r["body"])["observations"] for r in Agent.seen if r["path"] == "/v1/observations"]
    assert [o["value"] for batch in stored for o in batch] == [float(i) for i in range(7)]


def test_batcher_bounds_memory_and_reports_refusals(agent: str) -> None:
    Agent.down = True
    b = Batcher(Client(agent), max_pending=5, interval=60)
    b.add(*(Observation("so2", T0, float(i)) for i in range(8)))
    assert (b.pending, b.dropped) == (5, 3)
    b.close(grace=0)

    Agent.down = False
    refused: list[Observation] = []
    with Batcher(Client(agent), interval=0.01, on_error=lambda _e, obs: refused.extend(obs)) as b2:
        b2.add(Observation("nope", T0, 1))
    assert len(refused) == 1 and b2.pending == 0
