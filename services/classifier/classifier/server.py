"""The HTTP server: /healthz, /readyz and /version as every platform application serves them, and POST /v1/measure
on every replica."""

from __future__ import annotations

import contextlib
import json
import logging
import math
import os
import threading
import time
import urllib.parse
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from kaldera import Client, PlatformError, version
from kaldera.runtime import report_to_health

from .authz import Authorizer, Denied
from .follower import App
from .measures import Invalid, measure, parse
from .settings import Settings

LOG = logging.getLogger("classifier.http")
MAX_BODY = 64 << 10
PERMISSION = "classifier.measures.read"
ROUTES = {("POST", "/v1/measure"): PERMISSION}

Reader = Callable[[str], Client]


def reader_for(service: Client) -> Reader:
    """A client reading waveforms with the caller's token, from the service's own FDSN and events services."""
    return lambda token: Client(fdsn_url=service.fdsn_url, events_url=service.events_url, token=token, timeout=30.0)


def plain(v: Any) -> Any:  # noqa: ANN401
    """JSON-ready: NaN and infinities as null."""
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    return v


def make_handler(
    app: App, authz: Authorizer, reader: Reader, ready: Callable[[], bool]
) -> type[BaseHTTPRequestHandler]:
    """The request handler class."""

    def settings_for(volcano: str) -> Settings | None:
        if not app.settings:
            try:
                app.load(app.client.volcanoes())
            except (PlatformError, OSError, ValueError) as e:
                raise Invalid(503, "volcano settings unavailable") from e
        return app.settings.get(volcano)

    class Handler(BaseHTTPRequestHandler):
        server_version = "classifier"
        sys_version = ""

        def _send(self, status: int, body: bytes, json_body: bool, versioned: bool) -> None:
            self.send_response(status)
            if versioned:
                for k, v in version.headers().items():
                    self.send_header(k, v)
            if json_body:
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def do_GET(self) -> None:
            path = urllib.parse.urlsplit(self.path).path
            if path == "/healthz":
                self._send(200, b"", False, False)
            elif path == "/readyz":
                self._send(200 if ready() else 503, b"", False, True)
            elif path == "/version":
                self._send(200, json.dumps(version.info()).encode(), True, True)
            elif path in {p for _, p in ROUTES}:
                self._json(405, {"error": "method not allowed"})
            else:
                self._send(404, b"", False, False)

        def do_POST(self) -> None:
            t0 = time.monotonic()
            path = urllib.parse.urlsplit(self.path).path.rstrip("/")
            perm = ROUTES.get(("POST", path))
            if perm is None:
                self._json(404, {"error": "not found"})
                return
            try:
                status, body = self._measure(perm)
            except Exception:
                LOG.exception("request failed", extra={"path": path})
                status, body = 500, {"error": "internal error"}
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self._json(status, body)
            LOG.info("POST %s %d %.0f ms", path, status, (time.monotonic() - t0) * 1000)

        def _measure(self, perm: str) -> tuple[int, Any]:
            header = self.headers.get("Authorization")
            try:
                authz.require(header, perm)
            except Denied as d:
                return d.status, {"error": d.message}
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_BODY:
                return 413, {"error": "request body too large"}
            try:
                body = json.loads(self.rfile.read(n) if n else b"")
            except (ValueError, UnicodeDecodeError):
                return 400, {"error": "invalid JSON body"}
            token = (header or "").strip()[7:].strip()
            try:
                return 200, measure(parse(body), settings_for, reader(token), app.models)
            except Invalid as e:
                return e.status, {"error": e.message}

        def _json(self, status: int, body: Any) -> None:  # noqa: ANN401
            self._send(status, json.dumps(plain(body), allow_nan=False).encode(), True, True)

        def do_PUT(self) -> None:
            self._not_allowed()

        def do_DELETE(self) -> None:
            self._not_allowed()

        def do_PATCH(self) -> None:
            self._not_allowed()

        def _not_allowed(self) -> None:
            path = urllib.parse.urlsplit(self.path).path.rstrip("/")
            known = path in {p for _, p in ROUTES}
            self._json(405 if known else 404, {"error": "method not allowed" if known else "not found"})

        def log_message(self, *args: object) -> None:
            pass

    return Handler


def serve(addr: str, app: App, authz: Authorizer, reader: Reader, ready: Callable[[], bool]) -> ThreadingHTTPServer:
    """Serve in the background; addr is "host:port" or ":port". With KALDERA_HEALTH_URL set, also report to the
    health service, as serve_health does."""
    if os.environ.get("KALDERA_HEALTH_URL"):
        report_to_health()
    host, _, port = addr.rpartition(":")
    srv = ThreadingHTTPServer((host or "0.0.0.0", int(port)), make_handler(app, authz, reader, ready))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, name="http", daemon=True).start()
    return srv
