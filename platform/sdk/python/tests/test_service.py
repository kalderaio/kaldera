"""kaldera.service: routes, authorization, bodies and connections of the HTTP server; migrations; connections; start."""

from __future__ import annotations

import base64
import http.client
import json
import sys
import types
from collections.abc import Callable, Iterator
from contextlib import nullcontext
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest

from kaldera.service import audit
from kaldera.service.authz import PLATFORM, Authorizer, Caller, Denied, Fetch
from kaldera.service.http import ApiError, Readiness, Reply, Request, Routes, encode, serve
from kaldera.service.migrate import MigrationError, Migrations
from kaldera.service.postgres import PgPool
from kaldera.service.process import refuse_dev_credentials

Call = Callable[..., tuple[int, Any, "str | None"]]
Start = Callable[..., tuple[Call, Readiness]]


def token(**claims: str) -> str:
    body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"Bearer {body}.v1.k.sig"


ANA = token(sub="ana@x.test", kind="user")


def iam(url: str, tok: str) -> tuple[int, bytes]:
    """Allows demo.read everywhere and demo.write on //demo/mine."""
    q = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
    ok = q["permission"] == "demo.read" or (q["permission"] == "demo.write" and q["resource"] == "//demo/mine")
    return 200, json.dumps({"results": [{**q, "allowed": ok}]}).encode()


class Demo(Routes):
    service = "demo"
    max_body = 100

    def __init__(self) -> None:
        super().__init__()
        self.route("GET", "/v1/things/{id}", "demo.read", lambda r: {"id": r.params["id"], "by": r.caller.actor})
        self.route("POST", "/v1/things", "demo.read", self.create)
        self.route("PUT", "/v1/things/{id}", "demo.write", lambda r: r.body)
        self.route("POST", "/v1/files", "demo.read", lambda r: {"bytes": len(r.raw), "body": r.body}, raw=True)

    def create(self, req: Request) -> Reply:
        if req.body == {"bad": True}:
            raise ApiError(422, "no")
        return Reply(204) if req.body is None else Reply(201, req.body)


class PerResource(Routes):
    service = "per"
    authorizes = False

    def __init__(self) -> None:
        super().__init__()
        self.route(
            "GET", "/v1/{id}", "demo.write", lambda r: {"by": r.auth("demo.write", f"//demo/{r.params['id']}").actor}
        )


@pytest.fixture
def connect() -> Iterator[Start]:
    open_: list[tuple[ThreadingHTTPServer, http.client.HTTPConnection]] = []

    def start(api: Routes, max_upload: int = 1000) -> tuple[Call, Readiness]:
        ready = Readiness({"db": lambda: True}, ttl_s=0)
        srv = serve("127.0.0.1:0", api, Authorizer("http://iam", fetch=iam), ready, max_upload)
        conn = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=5)
        open_.append((srv, conn))

        def call(method: str, path: str, body: Any = None, auth: str | None = ANA) -> tuple[int, Any, str | None]:
            conn.request(method, path, body, {"Authorization": auth} if auth else {})
            r = conn.getresponse()
            data = r.read()
            return r.status, json.loads(data) if data else None, r.getheader("Connection")

        return call, ready

    yield start
    for srv, conn in open_:
        conn.close()
        srv.shutdown()
        srv.server_close()


def test_routes_bodies_and_errors(connect: Start) -> None:
    call, ready = connect(Demo())
    assert call("GET", "/v1/things/a%20b") == (200, {"id": "a b", "by": "ana@x.test"}, None)
    assert call("GET", "/nope")[0] == 404
    assert call("DELETE", "/v1/things/x")[0] == 405
    assert call("POST", "/v1/things", '{"a":1}')[:2] == (201, {"a": 1})
    assert call("POST", "/v1/things")[0] == 204
    assert call("POST", "/v1/things", '{"bad":true}')[:2] == (422, {"error": "no"})
    assert call("POST", "/v1/things", "{")[:2] == (400, {"error": "invalid JSON body"})
    assert call("GET", "/readyz")[0] == 200
    ready.stopping = True
    assert call("GET", "/readyz")[0] == 503


def test_an_upload_keeps_its_bytes_and_has_its_own_limit(connect: Start) -> None:
    call, _ = connect(Demo())
    assert call("POST", "/v1/files", b"\xff" * 500)[:2] == (200, {"bytes": 500, "body": None})
    assert call("POST", "/v1/files", b"x" * 1001)[0] == 413
    assert call("POST", "/v1/things", b"x" * 101)[0] == 413


@pytest.mark.parametrize(
    ("method", "path", "auth", "status"),
    [
        ("POST", "/v1/things", None, 401),
        ("PUT", "/v1/things/x", ANA, 403),
        ("POST", "/nope", ANA, 404),
        ("DELETE", "/v1/things", ANA, 405),
    ],
)
def test_a_refusal_with_an_unread_body_closes_the_connection(
    connect: Start, method: str, path: str, auth: str | None, status: int
) -> None:
    # Left open, the body would be read as the next request.
    call, _ = connect(Demo())
    assert call(method, path, "GET /v1/things/smuggled HTTP/1.1\r\n\r\n", auth)[::2] == (status, "close")
    assert call("GET", "/v1/things/next")[:2] == (200, {"id": "next", "by": "ana@x.test"})


def test_a_handler_can_authorize_on_its_own_resource(connect: Start) -> None:
    call, _ = connect(PerResource())
    assert call("GET", "/v1/mine")[:2] == (200, {"by": "ana@x.test"})
    assert call("GET", "/v1/theirs")[0] == 403
    assert call("GET", "/v1/mine", auth=None)[:2] == (401, {"error": "missing bearer token"})


def test_authorizer_fails_closed_and_caches_per_resource() -> None:
    asked: list[str] = []

    def fetch(url: str, tok: str) -> tuple[int, bytes]:
        asked.append(url)
        return iam(url, tok)

    a = Authorizer("http://iam", ttl_s=60, fetch=fetch)
    assert a.require(ANA, "demo.read").actor == "ana@x.test"
    a.require(ANA, "demo.read", PLATFORM)
    assert len(asked) == 1
    a.require(ANA, "demo.write", "//demo/mine")
    with pytest.raises(Denied) as e:
        a.require(ANA, "demo.write", "//demo/other")
    assert e.value.status == 403

    def down(url: str, tok: str) -> tuple[int, bytes]:
        raise OSError

    answers: list[tuple[Fetch, int]] = [
        (down, 503),
        (lambda _u, _t: (500, b""), 503),
        (lambda _u, _t: (200, b"[]"), 503),
        (lambda _u, _t: (401, b""), 401),
    ]
    for bad, status in answers:
        with pytest.raises(Denied) as e:
            Authorizer("http://iam", fetch=bad).require(ANA, "demo.read")
        assert e.value.status == status


def test_json_has_no_nan() -> None:
    assert encode({"a": [1.0, float("nan")], "t": (float("inf"),)}) == b'{"a":[1.0,null],"t":[null]}'


def test_migrations_are_numbered_and_linted(tmp_path: Path) -> None:
    m = Migrations("demo", tmp_path, 1)
    (tmp_path / "0001_a.sql").write_text("CREATE TABLE IF NOT EXISTS a (id int);")
    assert [(x.version, x.name) for x in m.load()] == [(1, "a")]
    (tmp_path / "0003_c.sql").write_text("SELECT 1;")
    with pytest.raises(MigrationError, match="without gaps"):
        m.load()
    (tmp_path / "0003_c.sql").rename(tmp_path / "0002_c.sql")
    (tmp_path / "0002_c.sql").write_text("DROP TABLE a;")
    with pytest.raises(MigrationError, match="destructive"):
        m.load()
    (tmp_path / "0002_c.sql").write_text("-- migrate:allow destructive\nDROP TABLE a;")
    assert len(m.load()) == 2


class Conn:
    def __init__(self) -> None:
        self.closed = False

    def transaction(self) -> Any:
        return nullcontext()

    def execute(self, sql: str) -> None:
        pass

    def close(self) -> None:
        self.closed = True


@pytest.fixture
def opened(monkeypatch: pytest.MonkeyPatch) -> list[Conn]:
    conns: list[Conn] = []

    def connect(url: str, **_: Any) -> Conn:
        conns.append(Conn())
        return conns[-1]

    fake = types.SimpleNamespace(connect=connect, OperationalError=type("OperationalError", (Exception,), {}))
    monkeypatch.setitem(sys.modules, "psycopg", fake)
    return conns


def test_connections_are_reused_up_to_the_size(opened: list[Conn]) -> None:
    p = PgPool("postgres://x", size=1)
    p.ping()
    p.ping()
    assert len(opened) == 1 and not opened[0].closed
    with p._conn(), p._conn():
        pass
    assert len(opened) == 2 and sum(c.closed for c in opened) == 1
    with pytest.raises(p._psycopg.OperationalError), p._conn():
        raise p._psycopg.OperationalError
    p.ping()
    assert sum(not c.closed for c in opened) == 1


def test_size_zero_opens_one_per_use(opened: list[Conn]) -> None:
    p = PgPool("postgres://x", size=0)
    p.ping()
    p.ping()
    assert len(opened) == 2 and all(c.closed for c in opened)


def test_production_refuses_development_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KALDERA_TOKEN", "real")
    monkeypatch.setenv("DEMO_DATABASE_URL", "postgres://demo:demo-dev@db/demo")
    refuse_dev_credentials("demo")
    monkeypatch.setenv("KALDERA_ENV", "production")
    with pytest.raises(SystemExit, match="demo: development credentials"):
        refuse_dev_credentials("demo")
    monkeypatch.setenv("DEMO_DATABASE_URL", "postgres://demo:s3cret@db/demo")
    refuse_dev_credentials("demo")


class Trail(audit.Sender):
    def __init__(self) -> None:
        super().__init__("http://iam", "")


@pytest.fixture
def trail(monkeypatch: pytest.MonkeyPatch) -> Trail:
    t = Trail()
    monkeypatch.setattr(audit, "_from_env", lambda: t)
    return t


def test_a_change_is_recorded_by_itself(connect: Start, trail: Trail) -> None:
    class Thermal(Demo):
        service = "thermal"

        def __init__(self) -> None:
            super().__init__()
            self.route("POST", "/v1/hotspots/import", "demo.read", self.load)

        def load(self, req: Request) -> dict[str, bool]:
            req.unchanged = req.q("dry_run") == "true"
            return {}

    call, _ = connect(Thermal())
    call("GET", "/v1/things/x")
    call("PUT", "/v1/things/x", "{}")
    call("POST", "/v1/things", '{"bad":true}')
    call("POST", "/v1/hotspots/import?dry_run=true")
    assert not trail.queue
    call("POST", "/v1/hotspots/import")
    call("POST", "/v1/things", "{}")
    first, second = trail.queue
    assert (first["service"], first["actor"], first["action"], first["target"]) == (
        "thermal",
        "user:ana@x.test",
        "hotspot.import",
        "/v1/hotspots/import",
    )
    assert len(first["id"]) == 32
    assert (second["action"], second["detail"]) == ("other.change", "POST /v1/things")


def test_the_caller_a_handler_authorizes_is_the_one_recorded(connect: Start, trail: Trail) -> None:
    api = PerResource()
    api.route("DELETE", "/v1/{id}", "demo.write", lambda r: r.auth("demo.write", "//demo/mine") and None)
    call, _ = connect(api)
    call("DELETE", "/v1/mine")
    assert [e["actor"] for e in trail.queue] == ["user:ana@x.test"]


def test_what_the_contract_leaves_out_is_not_recorded(trail: Trail) -> None:
    preview = audit.rule("forecast", "POST", "/v1/ffm/preview")
    assert preview.skip == "none"
    person, service = Caller("user", "ana@x.test"), Caller("service", "detector")
    audit.record("forecast", person, "POST", "/v1/ffm/preview", 200, preview)
    audit.record("x", service, "POST", "/v1/x", 200, audit.Rule("x", "people"))
    audit.record("x", Caller("device", "ST01"), "POST", "/v1/x", 200, audit.Rule("x"))
    assert not trail.queue
    audit.record("x", person, "POST", "/v1/x", 200, audit.Rule("x", "people"))
    audit.record("x", service, "POST", "/v1/x", 200, audit.Rule("x"))
    assert [e["actor"] for e in trail.queue] == ["user:ana@x.test", "service:detector"]


def test_entries_wait_until_iam_takes_them(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    (tmp_path / "token").write_text("tok\n")
    sent: list[int] = []
    answers: list[Exception | None] = [OSError("away"), None, audit.Refused("bad"), None]

    def post(url: str, token: str, body: bytes) -> None:
        assert (url, token) == ("http://iam/v1/audit/entries", "tok")
        a = answers.pop(0)
        if a:
            raise a
        sent.append(len(json.loads(body)["entries"]))

    s = audit.Sender("http://iam/", str(tmp_path / "token"), post)
    for i in range(2 * audit.MAX_BATCH + 1):
        s.add({"id": str(i)})
    assert not s.flush()
    assert len(s.queue) == 2 * audit.MAX_BATCH + 1
    assert s.flush()
    assert sent == [audit.MAX_BATCH, 1]
    assert sum("did not reach" in r.message for r in caplog.records) == audit.MAX_BATCH
