"""The HTTP server: health and readiness, request IDs, authorization, JSON errors, structured logs, graceful stop."""

from __future__ import annotations

import contextlib
import gzip
import json
import logging
import re
import secrets
import threading
import time
import urllib.parse
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from kaldera import version

from .api import Api, ApiError, Reply, Request, encode
from .authz import Authorizer, Denied

LOG = logging.getLogger("thermal.http")
MAX_BODY = 1 << 20
MAX_UPLOAD = 512 << 20
_SAFE_ID = re.compile(r"^[A-Za-z0-9._-]{1,128}$")


class Readiness:
    """Named dependency checks, each cached briefly; 503 once stopping."""

    def __init__(self, checks: dict[str, Callable[[], bool]], ttl_s: float = 5.0) -> None:
        self.checks = checks
        self.ttl_s = ttl_s
        self.stopping = False
        self._last: tuple[float, dict[str, str]] = (0.0, {})
        self._lock = threading.Lock()

    def report(self) -> tuple[bool, dict[str, str]]:
        """Whether ready, and each dependency's state."""
        if self.stopping:
            return False, {"server": "stopping"}
        with self._lock:
            at, res = self._last
            if time.monotonic() - at > self.ttl_s:
                res = {}
                for name, fn in self.checks.items():
                    try:
                        res[name] = "ok" if fn() else "unavailable"
                    except Exception as e:  # a check may fail in any way; it only makes the service unready
                        res[name] = f"unavailable: {type(e).__name__}"
                self._last = (time.monotonic(), res)
        return all(v == "ok" for v in res.values()), res


def make_handler(
    api: Api, authz: Authorizer, ready: Readiness, max_upload: int = MAX_UPLOAD
) -> type[BaseHTTPRequestHandler]:
    """The request handler class bound to the API; upload routes take bodies up to max_upload bytes."""

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "thermal"
        sys_version = ""

        def _send(self, status: int, body: Any, rid: str) -> None:  # noqa: ANN401
            data = b"" if body is None else encode(body)
            zipped = len(data) > 8192 and "gzip" in (self.headers.get("Accept-Encoding") or "")
            if zipped:
                data = gzip.compress(data, compresslevel=5)
            self.send_response(status)
            self.send_header("X-Request-Id", rid)
            for k, v in version.headers().items():
                self.send_header(k, v)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Vary", "Accept-Encoding")
            if zipped:
                self.send_header("Content-Encoding", "gzip")
            if body is not None:
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if data:
                self.wfile.write(data)

        def _handle(self, method: str) -> None:
            t0 = time.monotonic()
            given = self.headers.get("X-Request-Id", "")
            rid = given if _SAFE_ID.match(given) else secrets.token_hex(8)
            url = urllib.parse.urlsplit(self.path)
            path = url.path.rstrip("/") or "/"
            status = 500
            try:
                status, body = self._dispatch(method, path, url.query)
            except Exception:
                LOG.exception("request failed", extra={"request_id": rid, "path": path})
                status, body = 500, {"error": "internal error"}
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self._send(status, body, rid)
            if path not in ("/healthz", "/readyz", "/version"):
                LOG.info(
                    "request",
                    extra={
                        "request_id": rid,
                        "method": method,
                        "path": path,
                        "status": status,
                        "ms": round((time.monotonic() - t0) * 1000, 1),
                    },
                )

        def _dispatch(self, method: str, path: str, query: str) -> tuple[int, Any]:
            if path == "/healthz" and method == "GET":
                return 200, {"ok": True}
            if path == "/version" and method == "GET":
                return 200, version.info()
            if path == "/readyz" and method == "GET":
                ok, checks = ready.report()
                return (200 if ok else 503), {"ready": ok, "checks": checks}
            m = api.match(method, path)
            if m is None:
                return 404, {"error": "not found"}
            if m == "method":
                return 405, {"error": "method not allowed"}
            assert not isinstance(m, str)
            perm, handler, params, upload = m
            n = int(self.headers.get("Content-Length") or 0) if method in ("POST", "PATCH", "PUT") else 0
            try:
                caller = authz.require(self.headers.get("Authorization"), perm)
            except Denied as d:
                self.close_connection = n > 0
                return d.status, {"error": d.message}
            body: Any = None
            raw = b""
            if n > (max_upload if upload else MAX_BODY):
                self.close_connection = True
                return 413, {"error": "request body too large"}
            if method in ("POST", "PATCH", "PUT"):
                raw = self.rfile.read(n) if n else b""
                if not upload and raw.strip():
                    try:
                        body = json.loads(raw)
                    except (ValueError, UnicodeDecodeError):
                        return 400, {"error": "invalid JSON body"}
                elif not upload and (method != "POST" or "{" in path):
                    body = {}
            req = Request(
                urllib.parse.parse_qs(query, keep_blank_values=True), params, body, caller, raw if upload else b""
            )
            try:
                api.refresh()
                out = handler(req)
            except ApiError as e:
                return e.status, {"error": e.message}
            if isinstance(out, Reply):
                return out.status, out.body
            return req.status, out

        def do_GET(self) -> None:
            self._handle("GET")

        def do_POST(self) -> None:
            self._handle("POST")

        def do_PATCH(self) -> None:
            self._handle("PATCH")

        def do_DELETE(self) -> None:
            self._handle("DELETE")

        def do_PUT(self) -> None:
            self._handle("PUT")

        def log_message(self, *args: object) -> None:
            pass

    return Handler


class JsonFormatter(logging.Formatter):
    """One JSON object per line, with the record's extra fields."""

    _SKIP = set(logging.LogRecord("", 0, "", 0, "", None, None).__dict__) | {"message", "asctime"}

    def format(self, record: logging.LogRecord) -> str:
        """The record as JSON."""
        out: dict[str, Any] = {
            "time": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        out.update({k: v for k, v in record.__dict__.items() if k not in self._SKIP})
        if record.exc_info:
            out["error"] = self.formatException(record.exc_info)
        return json.dumps(out, default=str)


def serve(
    addr: str, api: Api, authz: Authorizer, ready: Readiness, max_upload: int = MAX_UPLOAD
) -> ThreadingHTTPServer:
    """Start serving in the background."""
    host, _, port = addr.rpartition(":")
    srv = ThreadingHTTPServer((host or "0.0.0.0", int(port)), make_handler(api, authz, ready, max_upload))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, name="http", daemon=True).start()
    return srv
