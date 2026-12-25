"""A served API over synthetic arrays and frames in memory, with IAM answered by a fake that knows a few people."""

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
from synth import SID_T, SID_V, T0, VENT, FakeImages, ScriptedWaves, doc, explosion, frame, minutes, scene, tremor

from infrasound.api import Api
from infrasound.cameras import parse as parse_camera
from infrasound.pipeline import ArrayProcessor, CameraProcessor
from infrasound.settings import MemorySettings, parse
from infrasound.store import MemoryStore

READ = ["infrasound.arrays.read", "infrasound.dome.read", "infrasound.settings.read"]
REVIEW = [*READ, "infrasound.settings.update", "infrasound.cameras.update"]
PEOPLE = {"viewer@example.org": READ, "reviewer@example.org": REVIEW, "nobody@example.org": []}
NOW = T0 + minutes(45)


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


def camera_body() -> dict[str, Any]:
    return {
        "volcano": "testvolcano",
        "label": "Crater, visible",
        "baseline": {"x0": 0.2, "y0": 0.7, "x1": 0.8, "y1": 0.7, "search": 0.5},
        "distance_m": 6000,
        "hfov_deg": 60,
        "rois": [{"id": "flank", "name": "South flank", "kind": "rockfall", "x": 0.4, "y": 0.55, "w": 0.2, "h": 0.2}],
        "profile_every_min": 10,
    }


@pytest.fixture(scope="module")
def served() -> Iterator[Served]:
    store, settings = MemoryStore(), MemorySettings()
    settings.write([("testvolcano", 0, doc())], "seed", "")
    conf = parse("testvolcano", doc())
    arrays = ArrayProcessor(store, ScriptedWaves([]), lambda vid: VENT)
    vb = arrays.layout(conf, conf.arrays[0]).vent_bearing()
    assert vb is not None
    arrays.waves = ScriptedWaves(
        [(T0 + minutes(20), vb[0], 340.0, explosion(2.0)), (T0 + minutes(25), vb[0], 340.0, tremor(0.1, 240))]
    )
    arrays.run({"testvolcano": conf}, T0 + minutes(41))
    imgs = FakeImages()
    for i in range(12):
        img = scene(640, 360, 0.2 + 0.005 * i, 0.4, 0.7)
        if i == 4:
            img[230:250, 300:320] = 230
        imgs.add(SID_V, T0 + minutes(5 * i - 20), frame(img))
    cams = CameraProcessor(store, imgs)
    store.put_camera(parse_camera(SID_V, camera_body()), 0, "seed")
    store.set_cursor(f"camera:{SID_V}", T0 - minutes(30))
    cams.run(NOW)
    vols = {"testvolcano": {"display_name": "Test volcano", "classification": {"mapping": {"rockfall": "RF"}}}}
    streams = [
        {"sid": SID_V, "station": "ST01", "sensor": "Crater visible", "format": "jpeg"},
        {"sid": SID_T, "station": "ST01", "sensor": "Crater thermal", "format": "jpeg"},
    ]

    def seismic(vid: str, rtype: str, start: datetime, end: datetime) -> list[datetime] | None:
        assert rtype == "RF"
        return [T0 + minutes(1), T0 + minutes(2), T0 - minutes(10)]

    iam = FakeIam()
    authz = Authorizer("http://iam.invalid", ttl_s=0.0, fetch=iam)
    ready = Readiness({"database": lambda: True, "iam": lambda: not iam.down}, ttl_s=0)
    api = Api(store, settings, arrays, cams, lambda: vols, lambda: streams, seismic, now=lambda: NOW)
    srv = serve("127.0.0.1:0", api, authz, ready)
    yield Served(Client(f"http://127.0.0.1:{srv.server_address[1]}"), store, iam)
    srv.shutdown()


def later(t: datetime, s: float) -> datetime:
    return t + timedelta(seconds=s)
