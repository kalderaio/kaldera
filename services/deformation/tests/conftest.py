"""A served API over a simulated network in memory, with IAM answered by a fake that knows three people."""

from __future__ import annotations

import base64
import json
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from kaldera.service.authz import Authorizer
from kaldera.service.http import Readiness, serve

from deformation.api import Api
from deformation.compute import Engine
from deformation.network import Network, load
from deformation.pipeline import Pipeline
from deformation.store import MemoryStore

NETWORK = Path(__file__).resolve().parents[3] / "deploy/local/config/deformation.json"
REGISTRY = Path(__file__).resolve().parents[3] / "deploy/local/config/network.json"


def local_network() -> Network:
    """The dev seed's network, placed with the dev registry's positions."""
    return load(NETWORK, json.loads(REGISTRY.read_text()))


NOW = datetime(2026, 6, 1, 6, 0, tzinfo=timezone.utc)
READ = ["deformation.solutions.read"]
ANALYST = [*READ, "deformation.annotations.update", "deformation.surveys.record", "deformation.models.run"]
PEOPLE = {
    "viewer@example.org": READ,
    "analyst@example.org": ANALYST,
    "reviewer@example.org": [*ANALYST, "deformation.models.prefer"],
    "nobody@example.org": [],
}


def token(sub: str, kind: str = "user", act: str = "") -> str:
    claims = {"sub": sub, "kind": kind, **({"act": act} if act else {})}
    body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"{body}.signature"


class FakeIam:
    """IAM's me/permissions: valid tokens are those of PEOPLE; down makes it unreachable."""

    def __init__(self) -> None:
        self.down = False
        self.calls = 0

    def __call__(self, url: str, tok: str) -> tuple[int, bytes]:
        self.calls += 1
        if self.down:
            raise OSError("connection refused")
        sub = json.loads(base64.urlsafe_b64decode(tok.split(".")[0] + "==")).get("sub") if "." in tok else None
        if sub not in PEOPLE:
            return 401, b'{"error":"invalid or expired token"}'
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
        res = [
            {"resource": r, "permission": p, "allowed": p in PEOPLE[sub]}
            for r in q["resource"]
            for p in q["permission"]
        ]
        return 200, json.dumps({"results": res}).encode()


@dataclass
class Client:
    """Calls the served API as someone."""

    base: str

    def call(
        self, method: str, path: str, who: str | None = "viewer@example.org", body: Any = None, via: str = ""
    ) -> tuple[int, Any]:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        if who:
            req.add_header("Authorization", f"Bearer {token(who, 'delegated', via) if via else token(who)}")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                raw = r.read()
                return r.status, json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            raw = e.read()
            return e.code, json.loads(raw) if raw else None


@dataclass
class Served:
    """The running test service."""

    client: Client
    store: MemoryStore
    engine: Engine
    iam: FakeIam
    ready: Readiness


@pytest.fixture(scope="module")
def served() -> Iterator[Served]:
    net = local_network()
    store = MemoryStore()
    engine = Engine(net, store, now=lambda: NOW.timestamp())
    Pipeline(net, store, engine, source="simulation", now=lambda: NOW).run_once()
    iam = FakeIam()
    authz = Authorizer("http://iam.invalid", ttl_s=0.0, fetch=iam)
    ready = Readiness({"database": lambda: True, "iam": lambda: not iam.down}, ttl_s=0)
    srv = serve("127.0.0.1:0", Api(engine, store), authz, ready)
    yield Served(Client(f"http://127.0.0.1:{srv.server_address[1]}"), store, engine, iam, ready)
    srv.shutdown()
