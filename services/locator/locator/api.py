"""The locator's HTTP API (contracts/openapi/locator.yaml): health, readiness, and locating one event as an analyst
asks, storing nothing.

POST /v1/events/{id}/locate needs events.events.update on the event, asked of IAM with the caller's own token (a
short cache per token, event and permission; anything but a clear yes is a refusal, an IAM that does not answer
503). The event is read with the locator's token.
"""

from __future__ import annotations

import contextlib
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from kaldera import Event, PlatformError, version
from kaldera.service.authz import Authorizer, Denied

from .follower import picks_of
from .locate import Pick
from .nonlinloc import ToolError
from .trial import Options, TrialError

LOG = logging.getLogger("locator.http")
PERMISSION = "events.events.update"
MAX_BODY = 256 << 10
MAX_PICKS = 500
LOCATE_PATH = re.compile(r"^/v1/events/([0-9a-fA-F-]{36})/locate$")


def event_name(ev: Event) -> str:
    """The event's resource name."""
    return f"//events.openkaldera.org/catalogues/{ev.get('catalogue') or 'main'}/events/{ev['id']}"


def parse_request(body: Any, ev: Event) -> tuple[list[Pick], dict[tuple[str, str], float], Options]:  # noqa: ANN401
    """The picks (the event's own when none are given), their weights and the options; 400 when malformed."""
    if not isinstance(body, dict):
        raise Denied(400, "the body is a JSON object")
    raw = body.get("picks")
    weight: dict[tuple[str, str], float] = {}
    if raw is None:
        picks = picks_of(ev)
    else:
        if not isinstance(raw, list) or len(raw) > MAX_PICKS:
            raise Denied(400, f"picks is a list of at most {MAX_PICKS}")
        try:
            picks = picks_of({"picks": raw})
            for r in raw:
                parts = str(r["sid"]).removeprefix("FDSN:").split("_")
                w = r.get("weight", 1.0)
                if w is not None:
                    weight[(f"{parts[0]}_{parts[1]}", str(r["phase"]))] = float(w)
        except (KeyError, TypeError, ValueError, IndexError) as e:
            raise Denied(400, "each pick needs sid, phase, an RFC 3339 time and a numeric weight") from e
    depth = body.get("depth_km")
    model = body.get("model")
    if depth is not None and not isinstance(depth, (int, float)):
        raise Denied(400, "depth_km is a number or null")
    if model is not None and not isinstance(model, str):
        raise Denied(400, "model is a model's name or null")
    return picks, weight, Options(model=model or None, depth_km=None if depth is None else float(depth))


LocateFn = Callable[[Event, list[Pick], dict[tuple[str, str], float], Options], dict[str, Any]]


class Api:
    """The routes, bound to the application's event reader and locator."""

    def __init__(
        self, authz: Authorizer, get_event: Callable[[str], Event], locate: LocateFn, concurrency: int = 2
    ) -> None:
        self.authz = authz
        self.get_event = get_event
        self.locate = locate
        self.slots = threading.BoundedSemaphore(concurrency)

    def handle(self, method: str, path: str, authorization: str | None, body: Any) -> tuple[int, Any]:  # noqa: ANN401
        """The status and JSON body for a request."""
        m = LOCATE_PATH.match(path)
        if not m:
            return 404, {"error": "not found"}
        if method != "POST":
            return 405, {"error": "method not allowed"}
        if not (authorization or "").strip():
            return 401, {"error": "missing bearer token"}
        try:
            ev = self.get_event(m.group(1).lower())
        except PlatformError as e:
            if e.status == 404:
                return 404, {"error": "no such event"}
            return 503, {"error": "the catalogue is unavailable"}
        try:
            self.authz.allow(authorization, PERMISSION, event_name(ev))
            if ev.get("deleted_at"):
                raise Denied(404, "no such event")
            picks, weight, options = parse_request(body, ev)
        except Denied as d:
            return d.status, {"error": d.message}
        if not self.slots.acquire(timeout=30):
            return 503, {"error": "the locator is busy; try again"}
        try:
            out = self.locate(ev, picks, weight, options)
        except TrialError as e:
            return 422, {"error": str(e)}
        except ToolError as e:
            LOG.error("trial location failed: %s", e)
            return 503, {"error": "NonLinLoc failed; try again"}
        finally:
            self.slots.release()
        return 200, {"event_id": ev["id"], "based_on_version": ev["version"], "volcano": ev["volcano"], **out}


def serve(addr: str, api: Api, ready: Callable[[], bool]) -> ThreadingHTTPServer:
    """Serve /healthz, /readyz and the API in the background."""

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "locator"
        sys_version = ""

        def _send(self, status: int, body: Any) -> None:  # noqa: ANN401
            data = b"" if body is None else json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Cache-Control", "no-store")
            for k, v in version.headers().items():
                self.send_header(k, v)
            if body is not None:
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if data:
                self.wfile.write(data)

        def _handle(self, method: str) -> None:
            t0 = time.monotonic()
            path = urllib.parse.urlsplit(self.path).path.rstrip("/") or "/"
            if method == "GET" and path == "/healthz":
                self._send(200, {"ok": True})
                return
            if method == "GET" and path == "/version":
                self._send(200, version.info())
                return
            if method == "GET" and path == "/readyz":
                ok = ready()
                self._send(200 if ok else 503, {"ready": ok})
                return
            body: Any = None
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_BODY:
                status, out = 413, {"error": "request body too large"}
            else:
                raw = self.rfile.read(n) if n else b""
                try:
                    body = json.loads(raw) if raw.strip() else {}
                    status, out = api.handle(method, path, self.headers.get("Authorization"), body)
                except (ValueError, UnicodeDecodeError):
                    status, out = 400, {"error": "invalid JSON body"}
                except Exception:
                    LOG.exception("request failed: %s %s", method, path)
                    status, out = 500, {"error": "internal error"}
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self._send(status, out)
            LOG.info("%s %s %d %.0f ms", method, path, status, (time.monotonic() - t0) * 1000)

        def do_GET(self) -> None:
            self._handle("GET")

        def do_POST(self) -> None:
            self._handle("POST")

        def do_PUT(self) -> None:
            self._handle("PUT")

        def do_DELETE(self) -> None:
            self._handle("DELETE")

        def log_message(self, *args: object) -> None:
            pass

    host, _, port = addr.rpartition(":")
    srv = ThreadingHTTPServer((host or "0.0.0.0", int(port)), Handler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, name="http", daemon=True).start()
    return srv
