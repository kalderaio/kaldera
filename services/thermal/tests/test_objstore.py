"""The S3 client against a tiny local stand-in that checks the signed headers and keeps objects."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from thermal.objstore import NotFound, S3Objects

OBJECTS: dict[str, bytes] = {}
BUCKETS: set[str] = set()
SEEN: list[str] = []


class FakeS3(BaseHTTPRequestHandler):
    objects, buckets, seen = OBJECTS, BUCKETS, SEEN

    def _ok(self) -> bool:
        auth = self.headers.get("Authorization", "")
        good = (
            auth.startswith("AWS4-HMAC-SHA256 Credential=ak/")
            and "Signature=" in auth
            and self.headers.get("x-amz-date")
        )
        if not good:
            self.send_response(403)
            self.end_headers()
        return bool(good)

    def _reply(self, code: int, body: bytes = b"") -> None:
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_HEAD(self) -> None:
        if self._ok():
            self.send_response(200 if self.path.strip("/") in self.buckets else 404)
            self.end_headers()

    def do_PUT(self) -> None:
        if not self._ok():
            return
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.seen.append(self.path)
        if self.path.count("/") == 1:
            self.buckets.add(self.path.strip("/"))
        else:
            self.objects[self.path] = body
        self._reply(200)

    def do_GET(self) -> None:
        if self._ok():
            body = self.objects.get(self.path)
            self._reply(404) if body is None else self._reply(200, body)

    def do_DELETE(self) -> None:
        if self._ok():
            self.objects.pop(self.path, None)
            self._reply(204)

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def s3() -> Iterator[S3Objects]:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeS3)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield S3Objects(f"127.0.0.1:{srv.server_address[1]}", "thermal", "ak", "sk")
    srv.shutdown()


def test_put_get_delete_and_bucket_creation(s3: S3Objects) -> None:
    assert s3.ready() and "thermal" in BUCKETS
    s3.put("insar/a b/0.grid", b"\x00\x01")
    assert "/thermal/insar/a%20b/0.grid" in SEEN
    assert s3.get("insar/a b/0.grid") == b"\x00\x01"
    s3.delete("insar/a b/0.grid")
    with pytest.raises(NotFound):
        s3.get("insar/a b/0.grid")


def test_from_env_refuses_dev_secrets_in_production(monkeypatch: pytest.MonkeyPatch) -> None:
    from thermal.objstore import ObjectError

    monkeypatch.setenv("S3_ENDPOINT", "s3:8333")
    monkeypatch.setenv("S3_ACCESS_KEY", "ak")
    monkeypatch.setenv("S3_SECRET_KEY", "kaldera-dev-secret")
    assert S3Objects.from_env("thermal").bucket == "thermal"
    monkeypatch.setenv("KALDERA_ENV", "production")
    with pytest.raises(ObjectError, match="development"):
        S3Objects.from_env("thermal")
