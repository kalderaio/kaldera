"""A served API over synthetic repeats in memory, with IAM answered by a fake that knows a few people."""

from __future__ import annotations

import base64
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass, replace
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).parent))

from kaldera.service.authz import Authorizer
from kaldera.service.http import Readiness, serve
from synth import STATIONS, FakeSource, build

from similarity.api import Api
from similarity.multiplets import Multiplets
from similarity.settings import Tuning
from similarity.store import MemoryStore

READ = ["similarity.families.read"]
REVIEW = [*READ, "similarity.families.update", "similarity.templates.update"]
PEOPLE = {"viewer@example.org": READ, "reviewer@example.org": REVIEW, "nobody@example.org": []}
TUNE = Tuning(volcano="testvolcano", enabled=True, stations=STATIONS, cc_threshold=0.8, min_stations=2)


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

    def call(self, method: str, path: str, who: str | None = "viewer@example.org", body: Any = None) -> tuple[int, Any]:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        if who:
            req.add_header("Authorization", f"Bearer {token(who)}")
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
    iam: FakeIam
    tunings: dict[str, Tuning]
    end: Any


@pytest.fixture(scope="module")
def served() -> Iterator[Served]:
    world = build(hours=3)
    store = MemoryStore()
    mult = Multiplets(store, FakeSource(world))
    for ev in world.catalogue():
        mult.process(ev, TUNE)
    end = world.start + timedelta(hours=3)
    tunings = {"testvolcano": TUNE, "other": replace(TUNE, volcano="other", enabled=False)}
    iam = FakeIam()
    authz = Authorizer("http://iam.invalid", ttl_s=0.0, fetch=iam)
    ready = Readiness({"database": lambda: True, "iam": lambda: not iam.down}, ttl_s=0)
    api = Api(
        store, mult, lambda: tunings, lambda: {"testvolcano": "Test volcano"}, now=lambda: end + timedelta(hours=1)
    )
    srv = serve("127.0.0.1:0", api, authz, ready)
    yield Served(Client(f"http://127.0.0.1:{srv.server_address[1]}"), store, iam, tunings, end)
    srv.shutdown()
