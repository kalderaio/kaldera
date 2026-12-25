"""The thermal cameras registered in the platform and the collector that turns their frames into ROI temperatures.

Cameras are the platform's image streams that are thermal (a sensor named thermal, a channel ending in T) or have a
camera document here. The registry gives each camera's volcano (the site of its station) and each volcano's summit.
The collector reads new frames through the data API as the service's own principal, a pass every poll interval, and
records every frame it looked at, so a frame is never processed twice.
"""

from __future__ import annotations

import logging
import math
import re
import threading
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol

from . import analysis
from .frames import FrameError, decode
from .settings import CAMERA, VOLCANO, CameraTuning, VolcanoTuning, camera_tuning, volcano_tuning
from .store import FrameRow, Store

LOG = logging.getLogger("thermal.cameras")
_THERMAL_SID = re.compile(r"_[A-Z]_T$")


class Platform(Protocol):
    """What the service reads from the platform (kaldera.Client)."""

    def segment_streams(self, kinds: Iterable[str] = ()) -> list[Any]:
        """Segment streams."""

    def segments(self, sids: str | Iterable[str], start: datetime, end: datetime) -> Iterator[Any]:
        """Files of streams."""

    def segment_content(self, sid: str, sha256: str, thumbnail: bool = False) -> bytes:
        """One file."""

    def network(self) -> dict[str, Any]:
        """The registry's network."""


@dataclass(frozen=True)
class Volcano:
    """A volcano and its summit."""

    id: str
    name: str
    lon: float
    lat: float


@dataclass(frozen=True)
class Camera:
    """A thermal image stream."""

    sid: str
    station: str
    sensor: str
    segment_seconds: int
    format: str
    volcano: str | None
    latest: dict[str, Any] | None


def is_thermal(sid: str, sensor: str) -> bool:
    """Whether a stream looks like a thermal camera's."""
    return bool(_THERMAL_SID.search(sid)) or "thermal" in sensor.lower() or "termal" in sensor.lower()


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6371.0088 * 2 * math.asin(min(1.0, math.sqrt(a)))


@dataclass
class World:
    """The registry's volcanoes and cameras as last read, with the settings documents."""

    store: Store
    platform: Platform | None
    volcanoes: dict[str, Volcano] = field(default_factory=dict)
    station_volcano: dict[str, str] = field(default_factory=dict)
    cameras: dict[str, Camera] = field(default_factory=dict)
    read_at: datetime | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def refresh(self) -> None:
        """Read the registry and the image streams again (keeping what was held when a read fails)."""
        if self.platform is None:
            return
        net = self.platform.network()
        vols = {}
        for v in net.get("volcanoes") or []:
            p = v.get("placement") or {}
            if p.get("kind") == "geo":
                vols[v["id"]] = Volcano(v["id"], v.get("display_name") or v["id"], float(p["lon"]), float(p["lat"]))
        sv = {}
        for s in net.get("sites") or []:
            if s.get("code") and s.get("monitors"):
                sv[s["code"]] = s["monitors"][0]
        docs = self.store.settings_current(CAMERA)
        cams = {}
        for s in self.platform.segment_streams(["image"]):
            if not (is_thermal(s["sid"], s.get("sensor", "")) or s["sid"] in docs):
                continue
            doc = docs.get(s["sid"])
            vid = (doc.doc or {}).get("volcano") if doc else None
            cams[s["sid"]] = Camera(
                s["sid"],
                s["station"],
                s.get("sensor", ""),
                int(s.get("segment_seconds") or 0),
                s.get("format", ""),
                vid or sv.get(s["station"]),
                s.get("latest"),
            )
        with self._lock:
            self.volcanoes, self.station_volcano, self.cameras = vols, sv, cams
            self.read_at = datetime.now(timezone.utc)

    def refresh_camera(self, sid: str, doc: dict[str, Any] | None) -> None:
        """Apply a camera document's volcano at once, without waiting for the next read."""
        with self._lock:
            cam = self.cameras.get(sid)
            if cam is not None:
                vid = (doc or {}).get("volcano") or self.station_volcano.get(cam.station)
                self.cameras[sid] = replace(cam, volcano=vid)

    def snapshot(self) -> tuple[dict[str, Volcano], dict[str, Camera]]:
        """The volcanoes and cameras held."""
        with self._lock:
            return dict(self.volcanoes), dict(self.cameras)

    def volcano_tuning(self, vid: str | None) -> VolcanoTuning:
        """A volcano's tuning (defaults for an unknown one)."""
        e = self.store.settings_current(VOLCANO).get(vid or "")
        return volcano_tuning(vid or "", e.doc if e else None)

    def camera_tuning(self, sid: str) -> CameraTuning:
        """A camera's tuning (defaults when it has no document)."""
        e = self.store.settings_current(CAMERA).get(sid)
        return camera_tuning(sid, e.doc if e else None)


@dataclass
class Collector:
    """Processes new frames of every enabled thermal camera."""

    world: World
    store: Store
    platform: Platform
    backfill_h: float = 6.0
    max_frames: int = 240
    now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)

    def run_once(self, stop: threading.Event | None = None) -> dict[str, int]:
        """One pass over every camera; returns frames processed per camera."""
        _, cams = self.world.snapshot()
        out = {}
        for sid, cam in sorted(cams.items()):
            if stop is not None and stop.is_set():
                break
            tune = self.world.camera_tuning(sid)
            if not tune.enabled:
                continue
            try:
                out[sid] = self.camera(cam, tune)
            except Exception:
                LOG.exception("camera pass failed", extra={"sid": sid})
        return out

    def camera(self, cam: Camera, tune: CameraTuning) -> int:
        """Process the camera's frames since the last one looked at."""
        now = self.now()
        last = self.store.last_frame_at(cam.sid)
        start = last + timedelta(milliseconds=1) if last else now - timedelta(hours=self.backfill_h)
        vt = self.world.volcano_tuning(cam.volcano)
        n = 0
        for f in self.platform.segments(cam.sid, start, now + timedelta(minutes=1)):
            if n >= self.max_frames:
                break
            if self.store.frame_seen(cam.sid, f["sha256"], f["start"]):
                continue
            self.frame(cam.sid, f["sha256"], f["start"], tune, vt)
            n += 1
        return n

    def frame(self, sid: str, sha: str, at: datetime, tune: CameraTuning, vt: VolcanoTuning) -> FrameRow:
        """Process one frame and record it (as failed when it gives no temperatures)."""
        try:
            th = decode(self.platform.segment_content(sid, sha), tune)
        except FrameError as e:
            row = FrameRow(sid, sha, at, "failed", error=str(e)[:300])
            self.store.put_frame(row, [])
            return row
        samples = analysis.frame_samples(self.store, tune, vt, th.temps, at, sha)
        t = th.temps[th.temps == th.temps]
        row = FrameRow(
            sid, sha, at, "ok", th.source, float(t.min()) if t.size else None, float(t.max()) if t.size else None
        )
        self.store.put_frame(row, samples)
        return row
