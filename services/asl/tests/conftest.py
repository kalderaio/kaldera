"""A synthetic network with a source on a known track, a fake platform source, a served API over it in memory, and
IAM answered by a fake that knows a few people."""

from __future__ import annotations

import base64
import json
import math
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
import pytest
from kaldera.service.authz import Authorizer
from kaldera.service.http import Readiness, serve

from asl.amplitude import Motion
from asl.api import Api
from asl.geo import StationPos, Terrain
from asl.pipeline import Pipeline
from asl.settings import Dr, Grid, Tuning
from asl.store import MemoryStore
from asl.synth import SUMMIT, amplitudes, ring
from asl.waves import StationMeta

T0 = datetime(2026, 11, 1, tzinfo=timezone.utc)
STATIONS = ring(7)
SITES = {"XX.S00": 1.6, "XX.S03": 0.7}
TUNE = Tuning(
    "testvolcano",
    enabled=True,
    stations=tuple(s.code for s in STATIONS),
    grid=Grid(half_width_km=5.0, spacing_m=100.0),
    min_stations=4,
    site_factors=SITES,
    dr=Dr(enabled=True, alarm_cm2=1.0, alarm_minutes=10),
    summit=SUMMIT,
)


def track(t: float) -> tuple[float, float, float, float]:
    """The true source (east, north, height, A0 in µm/s at 1 km) at Unix time t: down the south-west flank."""
    k = ((t - T0.timestamp()) % 3600) / 3600
    e, n = -400 - 1600 * k, -300 - 1200 * k
    return e, n, SUMMIT.elevation_m - 0.15 * math.hypot(e, n), 20.0 * (1 + k)


class FakeSource:
    """The synthetic world as the pipeline reads it: sinusoids at the band centre whose RMS in each minute is the
    model's amplitude from the source on its track at that minute (true site factors applied)."""

    def __init__(self, tune: Tuning = TUNE, rate: float = 50.0, sites: dict[str, float] | None = None) -> None:
        self.tune = replace(tune, site_factors=dict(SITES if sites is None else sites))
        self.rate = rate
        self.events: dict[str, dict[str, Any]] = {}
        self.coda: dict[str, dict[str, float]] = {}

    def stations(self, codes: list[str], channel: str) -> list[StationMeta]:
        return [StationMeta(s.code, s.lat, s.lon, s.elevation_m) for s in STATIONS if s.code in codes]

    def terrain(self, volcano: str) -> Terrain | None:
        return None

    def event(self, event_id: str) -> dict[str, Any]:
        return self.events[event_id]

    def motion(
        self, codes: list[str], channel: str, band: tuple[float, float], start: float, end: float
    ) -> dict[str, Motion]:
        f = math.sqrt(band[0] * band[1])
        n = int((end - start) * self.rate)
        t = start + np.arange(n) / self.rate
        minute = np.floor(t / 60) * 60
        out = {}
        for s in STATIONS:
            if s.code not in codes:
                continue
            amp = np.empty(n)
            for m in np.unique(minute):
                e, nn, z, a0 = track(float(m))
                a = amplitudes(self.tune, [s], e, nn, z, a0)[0] * 1e-6
                coda = self.coda_at(s.code, float(m))
                amp[minute == m] = (coda if coda is not None else a) * math.sqrt(2)
            vel = amp * np.sin(2 * math.pi * f * t)
            disp = -amp * np.cos(2 * math.pi * f * t) / (2 * math.pi * f)
            out[s.code] = Motion(s.code, start, self.rate, vel, disp)
        return out

    def coda_at(self, station: str, minute: float) -> float | None:
        for ev in self.events.values():
            t0 = datetime.fromisoformat(ev["origin"]["time"].replace("Z", "+00:00")).timestamp()
            if t0 <= minute < t0 + 120:
                return self.coda[ev["id"]][station]
        return None


def token(sub: str, kind: str = "user") -> str:
    body = base64.urlsafe_b64encode(json.dumps({"sub": sub, "kind": kind}).encode()).decode().rstrip("=")
    return f"{body}.signature"


READ = ["asl.sources.read"]
REVIEW = [*READ, "asl.calibrations.run"]
PEOPLE = {"viewer@example.org": READ, "reviewer@example.org": REVIEW, "nobody@example.org": []}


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


class FakePublisher:
    """Records what would be appended."""

    def __init__(self, have: set[str]) -> None:
        self.have = have
        self.sent: list[tuple[str, str, float, list[float]]] = []

    def registered(self) -> set[str]:
        return self.have

    def publish(self, station: str, channel: str, start: float, values: list[float]) -> None:
        self.sent.append((station, channel, start, values))


@dataclass
class Served:
    """The running test service."""

    client: Client
    store: MemoryStore
    iam: FakeIam
    source: FakeSource
    pipeline: Pipeline
    tunings: Callable[[], dict[str, Tuning]]
    now: datetime


@pytest.fixture(scope="module")
def served() -> Iterator[Served]:
    store = MemoryStore()
    source = FakeSource()
    pipeline = Pipeline(store, source)
    pipeline.compute(TUNE, T0.timestamp(), T0.timestamp() + 3600)
    now = T0 + timedelta(hours=1)
    tunings = {"testvolcano": TUNE, "other": Tuning("other")}
    iam = FakeIam()
    authz = Authorizer("http://iam.invalid", ttl_s=0.0, fetch=iam)
    ready = Readiness({"database": lambda: True, "iam": lambda: not iam.down}, ttl_s=0)
    api = Api(store, pipeline, lambda: tunings, lambda: {"testvolcano": "Test volcano"}, now=lambda: now)
    srv = serve("127.0.0.1:0", api, authz, ready)
    yield Served(
        Client(f"http://127.0.0.1:{srv.server_address[1]}"), store, iam, source, pipeline, lambda: tunings, now
    )
    srv.shutdown()


def positions() -> list[StationPos]:
    """The synthetic stations."""
    return STATIONS
