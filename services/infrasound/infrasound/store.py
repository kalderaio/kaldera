"""What the service keeps: in Postgres (the service's own database) or in memory (tests, trials)."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from typing import Any, Protocol

from .cameras import Camera, parse

UTC = timezone.utc


class Conflict(Exception):
    """A change made on top of a version that is no longer current (409)."""


@dataclass(frozen=True)
class WindowRow:
    """One sliding window's arrival on an array; the estimate is absent when the window was incoherent."""

    array_id: str
    t: datetime  # the window's centre
    baz_deg: float | None
    velocity_m_s: float | None
    correlation: float | None
    residual_s: float | None
    rms_pa: float
    peak_pa: float


@dataclass(frozen=True)
class DetectionRow:
    """An explosion or degassing arrival."""

    id: str
    volcano: str
    array_id: str
    kind: str
    onset: datetime
    origin: datetime
    duration_s: float
    baz_deg: float
    baz_dev_deg: float
    velocity_m_s: float
    correlation: float
    peak_pa: float
    reduced_pa: float
    distance_km: float
    asr: float | None = None
    seismic_um_s: float | None = None
    event_id: str | None = None
    catalogue: str = ""  # created | merged | matched | failed, once reported
    simulated: bool = False


@dataclass(frozen=True)
class ProfileRow:
    """A dome profile from one still."""

    sid: str
    t: datetime
    x_m: list[float]
    h_m: list[float]
    height_m: float
    area_m2: float
    volume_m3: float
    quality: float
    sha256: str


@dataclass(frozen=True)
class CameraDetection:
    """A rockfall or incandescence seen in one region of one still."""

    id: str
    sid: str
    volcano: str
    t: datetime
    roi_id: str
    kind: str
    value: float  # changed share, or hot pixels
    event_id: str | None = None
    event_type: str | None = None


class Store(Protocol):
    """The service's storage."""

    def ping(self) -> None: ...  # noqa: D102
    def put_windows(self, rows: list[WindowRow]) -> None: ...  # noqa: D102
    def windows(self, array_id: str, start: datetime, end: datetime) -> list[WindowRow]: ...  # noqa: D102
    def put_detection(self, d: DetectionRow) -> None: ...  # noqa: D102
    def set_detection_event(self, did: str, event_id: str | None, action: str) -> None: ...  # noqa: D102
    def detection(self, did: str) -> DetectionRow | None: ...  # noqa: D102
    def detections(  # noqa: D102
        self,
        start: datetime,
        end: datetime,
        volcano: str | None = None,
        array_id: str | None = None,
        kind: str | None = None,
        limit: int = 1000,
    ) -> list[DetectionRow]: ...
    def cursor(self, key: str) -> tuple[datetime | None, dict[str, Any]]: ...  # noqa: D102
    def set_cursor(self, key: str, at: datetime, extra: dict[str, Any] | None = None) -> None: ...  # noqa: D102
    def cameras(self) -> list[Camera]: ...  # noqa: D102
    def camera(self, sid: str) -> Camera | None: ...  # noqa: D102
    def put_camera(self, cam: Camera, version: int, by: str) -> Camera: ...  # noqa: D102
    def delete_camera(self, sid: str, version: int) -> None: ...  # noqa: D102
    def put_profile(self, p: ProfileRow) -> None: ...  # noqa: D102
    def profiles(self, sid: str, start: datetime, end: datetime, limit: int = 2000) -> list[ProfileRow]: ...  # noqa: D102
    def put_camera_detection(self, d: CameraDetection) -> None: ...  # noqa: D102
    def camera_detections(  # noqa: D102
        self, start: datetime, end: datetime, sid: str | None = None, unlinked: bool = False
    ) -> list[CameraDetection]: ...
    def link_camera_detection(self, did: str, event_id: str, event_type: str) -> None: ...  # noqa: D102
    def purge(self, before: datetime) -> int: ...  # noqa: D102


class MemoryStore:
    """Everything in memory (tests, trials)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._windows: dict[tuple[str, datetime], WindowRow] = {}
        self._dets: dict[str, DetectionRow] = {}
        self._cursors: dict[str, tuple[datetime, dict[str, Any]]] = {}
        self._cams: dict[str, Camera] = {}
        self._profiles: dict[tuple[str, datetime], ProfileRow] = {}
        self._cdets: dict[str, CameraDetection] = {}

    def ping(self) -> None:
        """Always answers."""

    def put_windows(self, rows: list[WindowRow]) -> None:
        """Insert or replace windows."""
        with self._lock:
            for r in rows:
                self._windows[(r.array_id, r.t)] = r

    def windows(self, array_id: str, start: datetime, end: datetime) -> list[WindowRow]:
        """An array's windows centred in [start, end), oldest first."""
        with self._lock:
            out = [w for (a, t), w in self._windows.items() if a == array_id and start <= t < end]
        return sorted(out, key=lambda w: w.t)

    def put_detection(self, d: DetectionRow) -> None:
        """Insert or replace a detection, keeping its catalogue link."""
        with self._lock:
            old = self._dets.get(d.id)
            if old is not None and old.event_id:
                d = replace(d, event_id=old.event_id, catalogue=old.catalogue)
            self._dets[d.id] = d

    def set_detection_event(self, did: str, event_id: str | None, action: str) -> None:
        """Record what the catalogue made of a detection."""
        with self._lock:
            d = self._dets.get(did)
            if d is not None:
                self._dets[did] = replace(d, event_id=event_id, catalogue=action)

    def detection(self, did: str) -> DetectionRow | None:
        """One detection."""
        with self._lock:
            return self._dets.get(did)

    def detections(
        self,
        start: datetime,
        end: datetime,
        volcano: str | None = None,
        array_id: str | None = None,
        kind: str | None = None,
        limit: int = 1000,
    ) -> list[DetectionRow]:
        """Detections with onsets in [start, end), newest first."""
        with self._lock:
            out = [
                d
                for d in self._dets.values()
                if start <= d.onset < end
                and (volcano is None or d.volcano == volcano)
                and (array_id is None or d.array_id == array_id)
                and (kind is None or d.kind == kind)
            ]
        return sorted(out, key=lambda d: d.onset, reverse=True)[:limit]

    def cursor(self, key: str) -> tuple[datetime | None, dict[str, Any]]:
        """How far a stream was processed, and what was kept about it."""
        with self._lock:
            at, extra = self._cursors.get(key, (None, {}))
        return at, dict(extra)

    def set_cursor(self, key: str, at: datetime, extra: dict[str, Any] | None = None) -> None:
        """Move a cursor."""
        with self._lock:
            self._cursors[key] = (at, dict(extra or {}))

    def cameras(self) -> list[Camera]:
        """Every configured camera."""
        with self._lock:
            return sorted(self._cams.values(), key=lambda c: c.sid)

    def camera(self, sid: str) -> Camera | None:
        """One camera."""
        with self._lock:
            return self._cams.get(sid)

    def put_camera(self, cam: Camera, version: int, by: str) -> Camera:
        """Write a camera's next version on top of version (0: new)."""
        with self._lock:
            have = self._cams[cam.sid].version if cam.sid in self._cams else 0
            if have != version:
                raise Conflict(f"{cam.sid} is at version {have}, not {version}")
            out = replace(cam, version=version + 1, updated_by=by, updated_at=datetime.now(UTC))
            self._cams[cam.sid] = out
            return out

    def delete_camera(self, sid: str, version: int) -> None:
        """Remove a camera at its current version."""
        with self._lock:
            have = self._cams[sid].version if sid in self._cams else 0
            if have != version:
                raise Conflict(f"{sid} is at version {have}, not {version}")
            del self._cams[sid]

    def put_profile(self, p: ProfileRow) -> None:
        """Insert or replace a profile."""
        with self._lock:
            self._profiles[(p.sid, p.t)] = p

    def profiles(self, sid: str, start: datetime, end: datetime, limit: int = 2000) -> list[ProfileRow]:
        """A camera's profiles in [start, end), oldest first (the newest limit of them)."""
        with self._lock:
            out = sorted(
                (p for (s, t), p in self._profiles.items() if s == sid and start <= t < end), key=lambda p: p.t
            )
        return out[-limit:]

    def put_camera_detection(self, d: CameraDetection) -> None:
        """Insert a detection once."""
        with self._lock:
            self._cdets.setdefault(d.id, d)

    def camera_detections(
        self, start: datetime, end: datetime, sid: str | None = None, unlinked: bool = False
    ) -> list[CameraDetection]:
        """Camera detections in [start, end), oldest first."""
        with self._lock:
            out = [
                d
                for d in self._cdets.values()
                if start <= d.t < end and (sid is None or d.sid == sid) and (not unlinked or d.event_id is None)
            ]
        return sorted(out, key=lambda d: d.t)

    def link_camera_detection(self, did: str, event_id: str, event_type: str) -> None:
        """Link a camera detection to a seismic event."""
        with self._lock:
            d = self._cdets.get(did)
            if d is not None:
                self._cdets[did] = replace(d, event_id=event_id, event_type=event_type)

    def purge(self, before: datetime) -> int:
        """Drop windows older than before."""
        with self._lock:
            old = [k for k in self._windows if k[1] < before]
            for k in old:
                del self._windows[k]
        return len(old)


def _f(v: Any) -> float | None:  # noqa: ANN401
    return None if v is None else float(v)


class PgStore:
    """Everything in the service's Postgres (psycopg 3, a small pool of connections)."""

    def __init__(self, url: str, size: int = 6) -> None:
        import psycopg

        self._psycopg = psycopg
        self.url = url
        self._pool: list[Any] = []
        self._lock = threading.Lock()
        self._size = size

    @contextmanager
    def _conn(self) -> Iterator[Any]:
        with self._lock:
            conn = self._pool.pop() if self._pool else None
        if conn is None or conn.closed:
            conn = self._psycopg.connect(self.url, connect_timeout=5, autocommit=True)
        try:
            with conn.transaction():
                yield conn
        except self._psycopg.OperationalError:
            conn.close()
            raise
        finally:
            if not conn.closed:
                with self._lock:
                    if len(self._pool) < self._size:
                        self._pool.append(conn)
                        conn = None
                if conn is not None:
                    conn.close()

    @staticmethod
    def _json(v: Any) -> Any:  # noqa: ANN401
        from psycopg.types.json import Jsonb

        return Jsonb(v)

    def ping(self) -> None:
        """Raise when Postgres does not answer."""
        with self._conn() as c:
            c.execute("SELECT 1")

    def put_windows(self, rows: list[WindowRow]) -> None:
        """Insert or replace windows."""
        if not rows:
            return
        with self._conn() as c, c.cursor() as cur:
            cur.executemany(
                "INSERT INTO windows (array_id, t, baz_deg, velocity_m_s, correlation, residual_s, rms_pa, peak_pa)"
                " VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (array_id, t) DO UPDATE SET"
                " baz_deg = EXCLUDED.baz_deg, velocity_m_s = EXCLUDED.velocity_m_s,"
                " correlation = EXCLUDED.correlation, residual_s = EXCLUDED.residual_s, rms_pa = EXCLUDED.rms_pa,"
                " peak_pa = EXCLUDED.peak_pa",
                [
                    (r.array_id, r.t, r.baz_deg, r.velocity_m_s, r.correlation, r.residual_s, r.rms_pa, r.peak_pa)
                    for r in rows
                ],
            )

    def windows(self, array_id: str, start: datetime, end: datetime) -> list[WindowRow]:
        """An array's windows centred in [start, end), oldest first."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT array_id, t, baz_deg, velocity_m_s, correlation, residual_s, rms_pa, peak_pa FROM windows"
                " WHERE array_id = %s AND t >= %s AND t < %s ORDER BY t LIMIT 50000",
                (array_id, start, end),
            ).fetchall()
        return [WindowRow(r[0], r[1], _f(r[2]), _f(r[3]), _f(r[4]), _f(r[5]), float(r[6]), float(r[7])) for r in rows]

    _DET = (
        "id, volcano, array_id, kind, onset, origin, duration_s, baz_deg, baz_dev_deg, velocity_m_s, correlation,"
        " peak_pa, reduced_pa, distance_km, asr, seismic_um_s, event_id, catalogue, simulated"
    )

    @staticmethod
    def _det(r: Any) -> DetectionRow:  # noqa: ANN401
        return DetectionRow(
            r[0], r[1], r[2], r[3], r[4], r[5], float(r[6]), float(r[7]), float(r[8]), float(r[9]), float(r[10]),
            float(r[11]), float(r[12]), float(r[13]), _f(r[14]), _f(r[15]), r[16], r[17], bool(r[18]),
        )  # fmt: skip

    def put_detection(self, d: DetectionRow) -> None:
        """Insert or replace a detection, keeping its catalogue link."""
        with self._conn() as c:
            c.execute(
                f"INSERT INTO detections ({self._DET}) VALUES"
                " (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
                " ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, onset = EXCLUDED.onset,"
                " origin = EXCLUDED.origin, duration_s = EXCLUDED.duration_s, baz_deg = EXCLUDED.baz_deg,"
                " baz_dev_deg = EXCLUDED.baz_dev_deg, velocity_m_s = EXCLUDED.velocity_m_s,"
                " correlation = EXCLUDED.correlation, peak_pa = EXCLUDED.peak_pa, reduced_pa = EXCLUDED.reduced_pa,"
                " distance_km = EXCLUDED.distance_km, asr = EXCLUDED.asr, seismic_um_s = EXCLUDED.seismic_um_s",
                (
                    d.id, d.volcano, d.array_id, d.kind, d.onset, d.origin, d.duration_s, d.baz_deg, d.baz_dev_deg,
                    d.velocity_m_s, d.correlation, d.peak_pa, d.reduced_pa, d.distance_km, d.asr, d.seismic_um_s,
                    d.event_id, d.catalogue, d.simulated,
                ),
            )  # fmt: skip

    def set_detection_event(self, did: str, event_id: str | None, action: str) -> None:
        """Record what the catalogue made of a detection."""
        with self._conn() as c:
            c.execute("UPDATE detections SET event_id = %s, catalogue = %s WHERE id = %s", (event_id, action, did))

    def detection(self, did: str) -> DetectionRow | None:
        """One detection."""
        with self._conn() as c:
            r = c.execute(f"SELECT {self._DET} FROM detections WHERE id = %s", (did,)).fetchone()
        return self._det(r) if r else None

    def detections(
        self,
        start: datetime,
        end: datetime,
        volcano: str | None = None,
        array_id: str | None = None,
        kind: str | None = None,
        limit: int = 1000,
    ) -> list[DetectionRow]:
        """Detections with onsets in [start, end), newest first."""
        q = f"SELECT {self._DET} FROM detections WHERE onset >= %s AND onset < %s"
        args: list[Any] = [start, end]
        for col, v in (("volcano", volcano), ("array_id", array_id), ("kind", kind)):
            if v is not None:
                q += f" AND {col} = %s"
                args.append(v)
        q += " ORDER BY onset DESC LIMIT %s"
        args.append(limit)
        with self._conn() as c:
            return [self._det(r) for r in c.execute(q, args).fetchall()]

    def cursor(self, key: str) -> tuple[datetime | None, dict[str, Any]]:
        """How far a stream was processed, and what was kept about it."""
        with self._conn() as c:
            r = c.execute("SELECT processed_to, extra FROM cursors WHERE key = %s", (key,)).fetchone()
        return (r[0], dict(r[1] or {})) if r else (None, {})

    def set_cursor(self, key: str, at: datetime, extra: dict[str, Any] | None = None) -> None:
        """Move a cursor."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO cursors (key, processed_to, extra) VALUES (%s, %s, %s) ON CONFLICT (key) DO UPDATE SET"
                " processed_to = EXCLUDED.processed_to, extra = EXCLUDED.extra, updated_at = now()",
                (key, at, self._json(extra or {})),
            )

    @staticmethod
    def _cam(r: Any) -> Camera:  # noqa: ANN401
        from dataclasses import replace as rep

        return rep(parse(r[0], r[1]), version=int(r[2]), updated_by=r[3], updated_at=r[4])

    def cameras(self) -> list[Camera]:
        """Every configured camera."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT sid, settings, version, updated_by, updated_at FROM cameras ORDER BY sid"
            ).fetchall()
        return [self._cam(r) for r in rows]

    def camera(self, sid: str) -> Camera | None:
        """One camera."""
        with self._conn() as c:
            r = c.execute(
                "SELECT sid, settings, version, updated_by, updated_at FROM cameras WHERE sid = %s", (sid,)
            ).fetchone()
        return self._cam(r) if r else None

    def put_camera(self, cam: Camera, version: int, by: str) -> Camera:
        """Write a camera's next version on top of version (0: new)."""
        with self._conn() as c:
            if version == 0:
                r = c.execute(
                    "INSERT INTO cameras (sid, volcano, settings, version, updated_by) VALUES (%s, %s, %s, 1, %s)"
                    " ON CONFLICT (sid) DO NOTHING RETURNING sid, settings, version, updated_by, updated_at",
                    (cam.sid, cam.volcano, self._json(cam.body()), by),
                ).fetchone()
            else:
                r = c.execute(
                    "UPDATE cameras SET volcano = %s, settings = %s, version = version + 1, updated_by = %s,"
                    " updated_at = now() WHERE sid = %s AND version = %s"
                    " RETURNING sid, settings, version, updated_by, updated_at",
                    (cam.volcano, self._json(cam.body()), by, cam.sid, version),
                ).fetchone()
            if r is None:
                cur = c.execute("SELECT version FROM cameras WHERE sid = %s", (cam.sid,)).fetchone()
                raise Conflict(f"{cam.sid} is at version {cur[0] if cur else 0}, not {version}")
        return self._cam(r)

    def delete_camera(self, sid: str, version: int) -> None:
        """Remove a camera at its current version."""
        with self._conn() as c:
            r = c.execute(
                "DELETE FROM cameras WHERE sid = %s AND version = %s RETURNING sid", (sid, version)
            ).fetchone()
            if r is None:
                cur = c.execute("SELECT version FROM cameras WHERE sid = %s", (sid,)).fetchone()
                raise Conflict(f"{sid} is at version {cur[0] if cur else 0}, not {version}")

    def put_profile(self, p: ProfileRow) -> None:
        """Insert or replace a profile."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO profiles (sid, t, x_m, h_m, height_m, area_m2, volume_m3, quality, sha256)"
                " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (sid, t) DO UPDATE SET x_m = EXCLUDED.x_m,"
                " h_m = EXCLUDED.h_m, height_m = EXCLUDED.height_m, area_m2 = EXCLUDED.area_m2,"
                " volume_m3 = EXCLUDED.volume_m3, quality = EXCLUDED.quality, sha256 = EXCLUDED.sha256",
                (p.sid, p.t, self._json(p.x_m), self._json(p.h_m), p.height_m, p.area_m2, p.volume_m3, p.quality,
                 p.sha256),
            )  # fmt: skip

    def profiles(self, sid: str, start: datetime, end: datetime, limit: int = 2000) -> list[ProfileRow]:
        """A camera's profiles in [start, end), oldest first (the newest limit of them)."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT sid, t, x_m, h_m, height_m, area_m2, volume_m3, quality, sha256 FROM profiles"
                " WHERE sid = %s AND t >= %s AND t < %s ORDER BY t DESC LIMIT %s",
                (sid, start, end, limit),
            ).fetchall()
        return [
            ProfileRow(r[0], r[1], list(r[2]), list(r[3]), float(r[4]), float(r[5]), float(r[6]), float(r[7]), r[8])
            for r in reversed(rows)
        ]

    def put_camera_detection(self, d: CameraDetection) -> None:
        """Insert a detection once."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO camera_detections (id, sid, volcano, t, roi_id, kind, value) VALUES"
                " (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING",
                (d.id, d.sid, d.volcano, d.t, d.roi_id, d.kind, d.value),
            )

    def camera_detections(
        self, start: datetime, end: datetime, sid: str | None = None, unlinked: bool = False
    ) -> list[CameraDetection]:
        """Camera detections in [start, end), oldest first."""
        q = (
            "SELECT id, sid, volcano, t, roi_id, kind, value, event_id, event_type FROM camera_detections"
            " WHERE t >= %s AND t < %s"
        )
        args: list[Any] = [start, end]
        if sid is not None:
            q += " AND sid = %s"
            args.append(sid)
        if unlinked:
            q += " AND event_id IS NULL"
        q += " ORDER BY t LIMIT 20000"
        with self._conn() as c:
            rows = c.execute(q, args).fetchall()
        return [CameraDetection(r[0], r[1], r[2], r[3], r[4], r[5], float(r[6]), r[7], r[8]) for r in rows]

    def link_camera_detection(self, did: str, event_id: str, event_type: str) -> None:
        """Link a camera detection to a seismic event."""
        with self._conn() as c:
            c.execute(
                "UPDATE camera_detections SET event_id = %s, event_type = %s WHERE id = %s", (event_id, event_type, did)
            )

    def purge(self, before: datetime) -> int:
        """Drop windows older than before."""
        with self._conn() as c:
            return int(c.execute("DELETE FROM windows WHERE t < %s", (before,)).rowcount or 0)
