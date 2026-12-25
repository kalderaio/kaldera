"""A served API over a memory store, with IAM answered by a fake that knows a few people and inputs read from
synthetic series."""

from __future__ import annotations

import base64
import json
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any

import numpy as np
import pytest
from kaldera.service.authz import Authorizer
from kaldera.service.http import Readiness, serve

from forecast.api import Api
from forecast.inputs import Series
from forecast.settings import Noise
from forecast.store import MemoryStore

READ = ["forecast.data.read"]
REVIEW = [*READ, "forecast.fits.update", "forecast.settings.update"]
PEOPLE = {"viewer@example.org": READ, "reviewer@example.org": REVIEW, "nobody@example.org": []}
NOW = datetime(2026, 11, 20, 6, 0, tzinfo=timezone.utc)
TF = NOW + timedelta(hours=30)
NOISE = Noise(volcano="testvolcano", enabled=True, pairs=("XX.A-XX.B", "XX.A"), stack_days=3, lookback_days=10)


def token(sub: str, kind: str = "user") -> str:
    body = base64.urlsafe_b64encode(json.dumps({"sub": sub, "kind": kind}).encode()).decode().rstrip("=")
    return f"{body}.signature"


class FakeIam:
    """IAM's me/permissions: valid tokens are those of PEOPLE."""

    def __call__(self, url: str, tok: str) -> tuple[int, bytes]:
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


class FakeInputs:
    """Hourly event counts accelerating towards TF; unknown stations fail like an unreachable source."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def fetch(self, volcano: str, inp: dict[str, Any], start: datetime, end: datetime) -> Series:
        self.calls.append((volcano, inp))
        if inp.get("station") == "XX.DOWN":
            raise OSError("503 unavailable")
        rng = np.random.default_rng(1)
        s = Series(unit="events/h", bin_s=3600)
        t = start
        while t < end:
            h = (TF - t).total_seconds() / 3600
            s.t.append(t)
            s.v.append(float(rng.poisson(400.0 / max(h, 0.5))))
            t += timedelta(hours=1)
        return s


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
    inputs: FakeInputs


@pytest.fixture(scope="module")
def served() -> Iterator[Served]:
    store = MemoryStore()
    inputs = FakeInputs()
    authz = Authorizer("http://iam.invalid", ttl_s=0.0, fetch=FakeIam())
    ready = Readiness({"database": lambda: True}, ttl_s=0)
    tunings = {"testvolcano": NOISE, "other": Noise(volcano="other")}
    api = Api(store, inputs, lambda: tunings, None, lambda: {"testvolcano": "Test volcano"}, now=lambda: NOW)
    srv = serve("127.0.0.1:0", api, authz, ready)
    yield Served(Client(f"http://127.0.0.1:{srv.server_address[1]}"), store, inputs)
    srv.shutdown()


def day0() -> date:
    return NOW.date()
