"""The HTTP server of a service: its routes, health and readiness, request IDs, authorization, JSON bodies and errors,
request logs and a graceful stop."""

from __future__ import annotations

import contextlib
import gzip
import json
import logging
import math
import re
import secrets
import threading
import time
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from .. import version
from . import audit
from .authz import Authorizer, Caller, Denied

__all__ = [
    "ApiError",
    "Handler",
    "Readiness",
    "Reply",
    "Request",
    "Routes",
    "encode",
    "finite",
    "json_object",
    "make_handler",
    "parse_time",
    "serve",
]

MAX_UPLOAD = 512 << 20
_SAFE_ID = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
_WITH_BODY = ("POST", "PATCH", "PUT")


class ApiError(Exception):
    """An answer other than success: its HTTP status and the message clients see."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _no_auth(permission: str, _resource: str) -> Caller:
    raise Denied(403, f"not allowed: needs {permission}")


@dataclass
class Request:
    """What a handler sees. raw holds the bytes of an upload route's body. auth(permission, resource) returns the
    caller or raises Denied, for a service whose handlers authorize (Routes.authorizes)."""

    query: dict[str, list[str]]
    params: dict[str, str]
    body: Any
    caller: Caller
    raw: bytes = b""
    auth: Callable[[str, str], Caller] = _no_auth
    status: int = 200
    #: Set for a request that changed nothing after all, such as a dry run, so the audit trail leaves it out.
    unchanged: bool = False
    extra: dict[str, Any] = field(default_factory=dict)

    def q(self, key: str) -> str | None:
        """The first value of a query parameter, or None."""
        v = self.query.get(key)
        return v[0] if v else None


@dataclass
class Reply:
    """A status and a JSON body (None for no content)."""

    status: int
    body: Any = None


Handler = Callable[[Request], Any]


def finite(v: Any) -> Any:  # noqa: ANN401
    """The value with NaN and infinities as None, which JSON can hold."""
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, dict):
        return {k: finite(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [finite(x) for x in v]
    return v


def encode(body: Any) -> bytes:  # noqa: ANN401
    """JSON, with NaN and infinities as null."""
    try:
        return json.dumps(body, separators=(",", ":"), allow_nan=False, default=str).encode()
    except ValueError:
        return json.dumps(finite(body), separators=(",", ":"), default=str).encode()


def json_object(body: Any) -> dict[str, Any]:  # noqa: ANN401
    """The body as a JSON object; 400 otherwise."""
    if not isinstance(body, dict):
        raise ApiError(400, "the body must be a JSON object")
    return body


def parse_time(s: str | None, name: str, default: datetime) -> datetime:
    """An RFC 3339 time, UTC when it has no offset; 400 when malformed."""
    if not s:
        return default
    try:
        t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError as e:
        raise ApiError(400, f"{name} must be an RFC 3339 time") from e
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


class Routes:
    """The base of a service's API: a route table. Subclasses name the service and add their routes and handlers."""

    #: The service's name, in the Server header and the request log.
    service = "kaldera"
    #: The largest JSON body, in bytes.
    max_body = 64 << 10
    #: False when what a route needs depends on what it touches: its handlers then call Request.auth themselves.
    authorizes = True

    def __init__(self) -> None:
        self.routes: list[tuple[str, re.Pattern[str], str, Handler]] = []
        self.uploads: list[Handler] = []
        self.audited: dict[Handler, audit.Rule] = {}

    def route(self, method: str, pattern: str, permission: str, handler: Handler, raw: bool = False) -> None:
        """Add a route; {name} matches one path segment. raw takes the body as uploaded bytes instead of JSON."""
        rx = re.compile("^" + re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", pattern) + "$")
        self.routes.append((method, rx, permission, handler))
        if raw:
            self.uploads.append(handler)
        self.audited[handler] = audit.rule(self.service, method, pattern)

    def match(self, method: str, path: str) -> tuple[str, Handler, dict[str, str]] | str | None:
        """The permission, handler and path parameters; "method" when only the method is wrong; None for 404."""
        seen = False
        for m, rx, perm, h in self.routes:
            g = rx.match(path)
            if g:
                if m == method:
                    return perm, h, {k: urllib.parse.unquote(v) for k, v in g.groupdict().items()}
                seen = True
        return "method" if seen else None

    def refresh(self) -> None:
        """Called before each handler, for a service that caches between requests."""

    def encode(self, body: Any) -> bytes:  # noqa: ANN401
        """A response body as JSON."""
        return encode(body)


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
    api: Routes, authz: Authorizer, ready: Readiness, max_upload: int = MAX_UPLOAD
) -> type[BaseHTTPRequestHandler]:
    """The request handler class bound to the API; upload routes take bodies up to max_upload bytes."""
    log = logging.getLogger(f"{api.service}.http")

    class RequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = api.service
        sys_version = ""

        def _send(self, status: int, body: Any, rid: str) -> None:  # noqa: ANN401
            data = b"" if body is None else api.encode(body)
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
            if self.close_connection:
                self.send_header("Connection", "close")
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
                log.exception("request failed", extra={"request_id": rid, "path": path})
                self.close_connection = True
                status, body = 500, {"error": "internal error"}
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self._send(status, body, rid)
            if path not in ("/healthz", "/readyz", "/version"):
                log.info(
                    "request",
                    extra={
                        "request_id": rid,
                        "method": method,
                        "path": path,
                        "status": status,
                        "ms": round((time.monotonic() - t0) * 1000, 1),
                    },
                )

        def _refuse(self, status: int, message: str) -> tuple[int, Any]:
            """An answer given before the body was read. The connection then closes, or the unread body would be taken
            for the next request."""
            if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
                self.close_connection = True
            return status, {"error": message}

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
                return self._refuse(404, "not found")
            if isinstance(m, str):
                return self._refuse(405, "method not allowed")
            perm, handler, params = m
            header = self.headers.get("Authorization")
            caller = Caller("", "")
            if api.authorizes:
                try:
                    caller = authz.require(header, perm)
                except Denied as d:
                    return self._refuse(d.status, d.message)
            elif not (header or "").lower().startswith("bearer "):
                return self._refuse(401, "missing bearer token")
            upload = handler in api.uploads
            body: Any = None
            raw = b""
            if method in _WITH_BODY:
                n = int(self.headers.get("Content-Length") or 0)
                if n > (max_upload if upload else api.max_body):
                    return self._refuse(413, "request body too large")
                raw = self.rfile.read(n) if n else b""
                if upload:
                    pass
                elif raw.strip():
                    try:
                        body = json.loads(raw)
                    except (ValueError, UnicodeDecodeError):
                        return 400, {"error": "invalid JSON body"}
                elif method != "POST" or "{" in path:
                    body = {}

            acting = caller

            def auth(permission: str, resource: str) -> Caller:
                nonlocal acting
                acting = authz.require(header, permission, resource)
                return acting

            req = Request(
                urllib.parse.parse_qs(query, keep_blank_values=True), params, body, caller, raw if upload else b"", auth
            )
            try:
                api.refresh()
                out = handler(req)
            except (ApiError, Denied) as e:
                return e.status, {"error": e.message}
            status, answer = (out.status, out.body) if isinstance(out, Reply) else (req.status, out)
            if not req.unchanged:
                audit.record(api.service, acting, method, path, status, api.audited[handler])
            return status, answer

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

    return RequestHandler


def serve(
    addr: str, api: Routes, authz: Authorizer, ready: Readiness, max_upload: int = MAX_UPLOAD
) -> ThreadingHTTPServer:
    """Start serving in the background; addr is "host:port" or ":port"."""
    host, _, port = addr.rpartition(":")
    srv = ThreadingHTTPServer((host or "0.0.0.0", int(port)), make_handler(api, authz, ready, max_upload))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, name="http", daemon=True).start()
    return srv
