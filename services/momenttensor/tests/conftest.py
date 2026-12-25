"""A synthetic volcano: stations with a flat displacement response, records forward-modelled with the service's
own Green's functions, an events service and IAM that know a few people."""

from __future__ import annotations

import base64
import json
import math
import sys
import urllib.parse
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from obspy import Inventory, Stream, Trace, UTCDateTime
from obspy.core.inventory import Channel, Network, Response, Site
from obspy.core.inventory import Station as InvStation
from obspy.signal.rotate import rotate_rt_ne

from momenttensor import decompose
from momenttensor.library import Library, Sampling
from momenttensor.runner import surface_elevation_km
from momenttensor.settings import Tuning, tuning
from momenttensor.waves import StationMeta, distance_azimuth

sys.path.insert(0, str(Path(__file__).parent))

ORIGIN_TIME = datetime(2026, 11, 20, 3, 4, 5, tzinfo=timezone.utc)
LAT, LON, DEPTH_KM = -7.54, 100.44, 3.0
GAIN = 1e9
RATE = 20.0
STATIONS = [("XX", f"S{i}", d, az) for i, (d, az) in enumerate(((6, 20), (10, 95), (14, 160), (18, 230), (24, 300)))]
TRUE = decompose.double_couple(40, 55, -70, 5e13)
VOLCANO = {
    "location": {
        "summit": {"lat": LAT, "lon": LON, "elevation_m": 2900},
        "model": {
            "name": "testmodel",
            "version": 2,
            "layers": [
                {"top_km": -3, "vp_km_s": 2.6, "vp_vs": 1.8},
                {"top_km": 1, "vp_km_s": 4.2, "vp_vs": 1.75},
                {"top_km": 6, "vp_km_s": 6.0, "vp_vs": 1.73},
            ],
        },
        "models": [{"name": "other", "layers": [{"top_km": -3, "vp_km_s": 3.5, "vp_vs": 1.75}]}],
    },
    "moment_tensor": {
        "enabled": True,
        "auto_min_magnitude": 2.5,
        "band_hz": [0.1, 0.5],
        "window_s": 40,
        "max_distance_km": 30,
        "max_time_shift_s": 1.2,
        "inversion_type": "deviatoric",
        "min_stations": 3,
    },
}


def tune() -> Tuning:
    return tuning("testvolcano", VOLCANO)


def position(d_km: float, az: float) -> tuple[float, float]:
    lat = LAT + d_km * math.cos(math.radians(az)) / 111.195
    lon = LON + d_km * math.sin(math.radians(az)) / (111.195 * math.cos(math.radians(LAT)))
    return lat, lon


def metas() -> list[StationMeta]:
    return [StationMeta(n, s, *position(d, az), 1000.0 + 100 * i) for i, (n, s, d, az) in enumerate(STATIONS)]


class FakeSource:
    """Stations, flat-response inventories and records of TRUE from the library's Green's functions."""

    def __init__(self, library: Library, t: Tuning, m: np.ndarray = TRUE) -> None:
        self.library, self.tune, self.m = library, t, m
        self.missing: set[str] = set()

    def stations(self, codes: tuple[str, ...], channels: str, at: datetime) -> list[StationMeta]:
        return [x for x in metas() if not codes or x.code in codes]

    def inventory(self, meta: StationMeta, channels: str, at: datetime) -> Inventory:
        resp = Response.from_paz([], [], GAIN, input_units="M", output_units="COUNTS", normalization_frequency=1.0)
        chans = [
            Channel(
                f"HH{c}",
                "",
                meta.latitude,
                meta.longitude,
                meta.elevation_m,
                0,
                azimuth=az,
                dip=dip,
                sample_rate=RATE,
                response=resp,
            )
            for c, az, dip in (("Z", 0, -90), ("N", 0, 0), ("E", 90, 0))
        ]
        st = InvStation(
            meta.station, meta.latitude, meta.longitude, meta.elevation_m, channels=chans, site=Site(name=meta.station)
        )
        return Inventory(networks=[Network(meta.network, stations=[st])], source="test")

    def waveforms(self, meta: StationMeta, channels: str, start: datetime, end: datetime) -> Stream:
        if meta.code in self.missing:
            raise ValueError("no data")
        t = self.tune
        samp = Sampling.for_band(t.band_hz, t.window_s)
        surface = surface_elevation_km(metas())
        earth = t.velocity_model().earth(surface)
        dist, az, baz = distance_azimuth(LAT, LON, meta.latitude, meta.longitude)
        g = self.library.at(earth, (DEPTH_KM + surface) * 1000, dist, samp, t.max_distance_km * 1000)
        from momenttensor.greens import combine

        zrt = combine(g, self.m, az)
        n, e = rotate_rt_ne(zrt[1], zrt[2], baz)
        gt = np.arange(g.shape[1]) * samp.dt - samp.n_pre * samp.dt
        npts = int((end - start).total_seconds() * RATE)
        tt = (start - ORIGIN_TIME).total_seconds() + np.arange(npts) / RATE
        out = Stream()
        for c, x in (("Z", zrt[0]), ("N", n), ("E", e)):
            y = np.interp(tt, gt, x, left=0.0, right=float(x[-1])) * GAIN
            tr = Trace(y.astype(np.float64))
            tr.stats.network, tr.stats.station, tr.stats.location, tr.stats.channel = (
                meta.network,
                meta.station,
                "",
                f"HH{c}",
            )
            tr.stats.sampling_rate, tr.stats.starttime = RATE, UTCDateTime(start)
            out += tr
        return out


def event(eid: str = "ev1", magnitude: float = 3.1, catalogue: str = "main", origin: bool = True) -> dict[str, Any]:
    o = {
        "id": "or1",
        "time": ORIGIN_TIME.isoformat().replace("+00:00", "Z"),
        "latitude": LAT,
        "longitude": LON,
        "depth_km": DEPTH_KM,
    }
    return {
        "id": eid,
        "catalogue": catalogue,
        "volcano": "testvolcano",
        "version": 3,
        "time": o["time"],
        "magnitude": magnitude,
        "origin": o if origin else None,
        "origins": [o] if origin else [],
        "moment_tensor": None,
        "moment_tensors": [],
    }


class FakeClient:
    """The events service: events by id, moment tensors appended."""

    def __init__(self, events: list[dict[str, Any]]) -> None:
        self.events = {e["id"]: deepcopy(e) for e in events}
        self.posted: list[tuple[str, dict[str, Any]]] = []

    def get_event(self, eid: str) -> dict[str, Any]:
        from kaldera import PlatformError

        if eid not in self.events:
            raise PlatformError(404, "event not found")
        return deepcopy(self.events[eid])

    def list_events(self, volcano: str, start: Any, end: Any) -> list[dict[str, Any]]:
        return [{k: v for k, v in e.items() if k not in ("origins", "moment_tensors")} for e in self.events.values()]

    def put_moment_tensor(self, eid: str, body: dict[str, Any]) -> dict[str, Any]:
        self.posted.append((eid, deepcopy(body)))
        ev = self.events[eid]
        mt = {**body, "id": f"mt{len(self.posted)}", "author": "service:momenttensor"}
        ev["moment_tensors"] = [mt, *ev["moment_tensors"]]
        ev["moment_tensor"] = mt
        return deepcopy(ev)


def token(sub: str, kind: str = "user") -> str:
    body = base64.urlsafe_b64encode(json.dumps({"sub": sub, "kind": kind}).encode()).decode().rstrip("=")
    return f"{body}.signature"


MAIN = "//events.openkaldera.org/catalogues/main"
PEOPLE: dict[str, dict[str, list[str]]] = {
    "analyst@example.org": {MAIN: ["momenttensor.runs.read", "momenttensor.runs.create"]},
    "viewer@example.org": {MAIN: ["momenttensor.runs.read"]},
    "outsider@example.org": {"//events.openkaldera.org/catalogues/private": ["momenttensor.runs.read"]},
}


class FakeIam:
    """IAM's me/permissions per catalogue; down makes it unreachable."""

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
            {"resource": r, "permission": p, "allowed": p in PEOPLE[sub].get(r, [])}
            for r in q["resource"]
            for p in q["permission"]
        ]
        return 200, json.dumps({"results": res}).encode()


@pytest.fixture(scope="session")
def library(tmp_path_factory: pytest.TempPathFactory) -> Library:
    return Library(tmp_path_factory.mktemp("greens"))


def later(s: float) -> datetime:
    return ORIGIN_TIME + timedelta(seconds=s)
