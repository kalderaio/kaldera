"""The agent's local API over its Unix socket, with the standard library only."""

from __future__ import annotations

import http.client
import json
import math
import os
import socket
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, BinaryIO

DEFAULT_SOCKET = "/run/kaldera/agent.sock"
SOCKET_ENV = "KALDERA_AGENT_SOCKET"


class AgentError(Exception):
    """The agent's refusal, or no agent at all (status 0). retryable is False when the same request cannot succeed."""

    def __init__(self, status: int, message: str, retryable: bool) -> None:
        super().__init__(f"agent: {status}: {message}")
        self.status = status
        self.message = message
        self.retryable = retryable


@dataclass
class Observation:
    """One reading of a channel the station is registered for. A naive time is taken as UTC; seq 0 lets the agent
    number the reading."""

    channel: str
    time: datetime
    value: float
    quality: int = 0
    seq: int = 0


@dataclass
class Channel:
    """A channel the station is registered for."""

    id: str
    unit: str


@dataclass
class Station:
    """The station the agent runs; channels is empty when any channel is accepted."""

    station_id: str
    agent_version: str
    channels: list[Channel] = field(default_factory=list)


@dataclass
class Segment:
    """One file of a segment stream (an image, a spectrum, an instrument's raw file)."""

    sid: str
    start: datetime
    end: datetime
    content_type: str = "application/octet-stream"


def rfc3339(t: datetime) -> str:
    """UTC with microseconds, as the agent reads it."""
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


class _UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float) -> None:
        super().__init__("agent", timeout=timeout)
        self._path = path

    def connect(self) -> None:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(self.timeout)
        try:
            s.connect(self._path)
        except OSError:
            s.close()
            raise
        self.sock = s


class Client:
    """A client for the local agent. Nothing connects until the first call, so a program can start before the agent.

    socket  the agent's socket; default $KALDERA_AGENT_SOCKET, then /run/kaldera/agent.sock
    """

    def __init__(self, socket_path: str | None = None, timeout: float = 30.0) -> None:
        self.socket_path = socket_path or os.environ.get(SOCKET_ENV) or DEFAULT_SOCKET
        self.timeout = timeout

    def station(self) -> Station:
        """Who this station is and the channels it accepts."""
        v = self._call("GET", "/v1/station")
        return Station(
            station_id=str(v.get("station_id", "")),
            agent_version=str(v.get("agent_version", "")),
            channels=[Channel(id=str(c["id"]), unit=str(c.get("unit", ""))) for c in v.get("channels") or []],
        )

    def observe(self, observations: list[Observation]) -> int:
        """Store readings; returns how many, once they are on disk. All or nothing: one unknown channel refuses the
        whole batch. A reading with a sequence number already used is skipped, not stored twice."""
        if not observations:
            return 0
        items = []
        for i, o in enumerate(observations):
            if not math.isfinite(o.value):
                raise AgentError(0, f"observation {i}: the value must be finite", False)
            item: dict[str, Any] = {"channel": o.channel, "time": rfc3339(o.time), "value": o.value}
            if o.quality:
                item["quality"] = o.quality
            if o.seq:
                item["seq"] = o.seq
            items.append(item)
        body = json.dumps({"observations": items}).encode()
        v = self._call("POST", "/v1/observations", body, {"Content-Type": "application/json"})
        return int(v.get("accepted", 0))

    def put_segment(self, segment: Segment, body: bytes | BinaryIO) -> None:
        """Hand over a file; returns once the agent holds it. It is uploaded later and kept until the platform has it.
        A file object is streamed, never held in memory whole."""
        headers = {
            "X-Segment-Sid": segment.sid,
            "X-Segment-Start": rfc3339(segment.start),
            "X-Segment-End": rfc3339(segment.end),
            "Content-Type": segment.content_type,
        }
        self._call("POST", "/v1/segments", body, headers)

    def report_health(self, component: str, ok: bool, detail: str = "") -> None:
        """A program's own health, sent with the station's heartbeat; report at least every 2 minutes."""
        h: dict[str, Any] = {"component": component, "ok": ok}
        if detail:
            h["detail"] = detail
        self._call("POST", "/v1/health", json.dumps(h).encode(), {"Content-Type": "application/json"})

    def _call(
        self, method: str, path: str, body: bytes | BinaryIO | None = None, headers: dict[str, str] | None = None
    ) -> dict[str, Any]:
        conn = _UnixConnection(self.socket_path, self.timeout)
        try:
            # http.client sends a file object chunked and bytes with a Content-Length.
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            status, data = resp.status, resp.read()
        except OSError as e:
            raise AgentError(0, f"{self.socket_path}: {e}", True) from None
        finally:
            conn.close()
        text = data.decode("utf-8", "replace")
        try:
            parsed: Any = json.loads(text) if text.strip() else {}
        except ValueError:
            parsed = {}
        result: dict[str, Any] = parsed if isinstance(parsed, dict) else {}
        if status >= 300:
            raise AgentError(
                status,
                str(result.get("error") or text.strip()),
                bool(result.get("retryable", status >= 500 or status == 429)),
            )
        return result
