"""A served API over the synthetic platform in memory, with IAM answered by a fake that knows a few people."""

from __future__ import annotations

import base64
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).parent))

from kaldera.service.authz import Authorizer
from kaldera.service.http import Readiness, serve
from synth import T0, FakePlatform

from thermal.api import Api
from thermal.cameras import Collector, World
from thermal.objstore import MemoryObjects
from thermal.store import MemoryStore

READ = ["thermal.data.read"]
ANALYST = [*READ, "thermal.cameras.update", "thermal.hotspots.import", "thermal.insar.import"]
REVIEWER = [*ANALYST, "thermal.settings.update"]
PEOPLE = {
    "viewer@example.org": READ,
    "analyst@example.org": ANALYST,
    "reviewer@example.org": REVIEWER,
    "nobody@example.org": [],
}


def token(sub: str, kind: str = "user") -> str:
    body = base64.urlsafe_b64encode(json.dumps({"sub": sub, "kind": kind}).encode()).decode().rstrip("=")
    return f"{body}.signature"


class FakeIam:
    """IAM's me/permissions: valid tokens are those of PEOPLE; down makes it unreachable."""

    def __init__(self) -> None:
        self.down = False

    def __call__(self, url: str, tok: str) -> tuple[int, bytes]:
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
        self,
        method: str,
        path: str,
        who: str | None = "viewer@example.org",
        body: Any = None,
        raw: bytes | None = None,
    ) -> tuple[int, Any]:
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(self.base + path, data=data, method=method)
        if who:
            req.add_header("Authorization", f"Bearer {token(who)}")
        if data is not None:
            req.add_header("Content-Type", "application/octet-stream" if raw is not None else "application/json")
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                out = r.read()
                return r.status, json.loads(out) if out else None
        except urllib.error.HTTPError as e:
            out = e.read()
            return e.code, json.loads(out) if out else None


@dataclass
class Served:
    """The running test service."""

    client: Client
    store: MemoryStore
    world: World
    collector: Collector
    objects: MemoryObjects
    iam: FakeIam
    now: list[datetime]


@pytest.fixture(scope="module")
def served() -> Iterator[Served]:
    store = MemoryStore()
    platform = FakePlatform()
    world = World(store, platform)
    world.refresh()
    clock = [T0 + timedelta(hours=8)]
    collector = Collector(world, store, platform, backfill_h=24, now=lambda: clock[0])
    objects = MemoryObjects()
    iam = FakeIam()
    authz = Authorizer("http://iam.invalid", ttl_s=0.0, fetch=iam)
    ready = Readiness({"database": lambda: True, "iam": lambda: not iam.down}, ttl_s=0)
    api = Api(store, world, objects, now=lambda: clock[0])
    srv = serve("127.0.0.1:0", api, authz, ready, max_upload=8 << 20)
    yield Served(Client(f"http://127.0.0.1:{srv.server_address[1]}"), store, world, collector, objects, iam, clock)
    srv.shutdown()
