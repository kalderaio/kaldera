"""What the service keeps: source locations, reduced displacement and site-factor calibrations, in Postgres (the
service's own database) or in memory (tests, trials)."""

from __future__ import annotations

import secrets
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any, Protocol


def new_id(prefix: str) -> str:
    """A short random id with a kind prefix."""
    return f"{prefix}-{secrets.token_hex(5)}"


@dataclass
class Location:
    """One window's located source."""

    volcano: str
    time: datetime  # window start
    window_s: int
    lat: float
    lon: float
    e_m: float
    n_m: float
    elevation_m: float
    a0: float  # µm/s at 1 km
    misfit: float
    stations: int
    semi_major_m: float
    semi_minor_m: float
    azimuth_deg: float
    at_edge: bool
    signature: str
    amplitudes: dict[str, float] = field(default_factory=dict)  # µm/s per station


@dataclass
class DrRow:
    """One station's reduced displacement over one minute."""

    volcano: str
    station: str
    time: datetime
    body_cm2: float
    surface_cm2: float
    distance_m: float
    located: bool  # the distance is to that minute's located source, not the summit


@dataclass
class Calibration:
    """A site-factor calibration from chosen located events by coda normalisation."""

    id: str
    volcano: str
    events: list[str]
    params: dict[str, Any]
    status: str  # queued, running, done, failed
    review: str  # pending, accepted, rejected
    created_by: str
    created_at: datetime
    factors: dict[str, dict[str, float]] = field(default_factory=dict)  # station -> factor, scatter, events
    per_event: list[dict[str, Any]] = field(default_factory=list)
    previous: dict[str, float] = field(default_factory=dict)
    error: str = ""
    finished_at: datetime | None = None
    reviewed_by: str = ""
    reviewed_at: datetime | None = None
    note: str = ""


class Store(Protocol):
    """The store's operations."""

    def ping(self) -> None:
        """Raise when the store does not answer."""
        ...

    def put_locations(self, rows: list[Location]) -> None:
        """Store windows, replacing those at the same volcano and time."""
        ...

    def locations(self, volcano: str, start: datetime, end: datetime, limit: int = 20000) -> list[Location]:
        """Windows in [start, end), oldest first."""
        ...

    def location_at(self, volcano: str, t: datetime) -> Location | None:
        """The window starting at t, or the latest before it."""
        ...

    def put_dr(self, rows: list[DrRow]) -> None:
        """Store minutes, replacing those at the same volcano, station and time."""
        ...

    def dr(self, volcano: str, start: datetime, end: datetime, station: str | None = None) -> list[DrRow]:
        """Minutes in [start, end), oldest first."""
        ...

    def put_calibration(self, c: Calibration) -> None:
        """Create or replace a calibration."""
        ...

    def calibration(self, cal_id: str) -> Calibration | None:
        """One calibration."""
        ...

    def calibrations(self, volcano: str | None, limit: int = 100) -> list[Calibration]:
        """Calibrations, newest first."""
        ...

    def claim_calibration(self) -> Calibration | None:
        """Take the oldest queued calibration, marking it running."""
        ...

    def audit(self, actor: str, action: str, resource: str, detail: str = "") -> None:
        """Record who changed what."""
        ...


class MemoryStore:
    """Everything in memory."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loc: dict[tuple[str, datetime], Location] = {}
        self._dr: dict[tuple[str, str, datetime], DrRow] = {}
        self._cal: dict[str, Calibration] = {}
        self.audits: list[tuple[str, str, str, str]] = []

    def ping(self) -> None:
        """Always answers."""

    def put_locations(self, rows: list[Location]) -> None:
        """Store windows."""
        with self._lock:
            for r in rows:
                self._loc[(r.volcano, r.time)] = r

    def locations(self, volcano: str, start: datetime, end: datetime, limit: int = 20000) -> list[Location]:
        """Windows in range."""
        with self._lock:
            rows = [r for (v, t), r in self._loc.items() if v == volcano and start <= t < end]
        return sorted(rows, key=lambda r: r.time)[-limit:]

    def location_at(self, volcano: str, t: datetime) -> Location | None:
        """The window at or before t."""
        with self._lock:
            rows = [r for (v, tt), r in self._loc.items() if v == volcano and tt <= t]
        return max(rows, key=lambda r: r.time) if rows else None

    def put_dr(self, rows: list[DrRow]) -> None:
        """Store minutes."""
        with self._lock:
            for r in rows:
                self._dr[(r.volcano, r.station, r.time)] = r

    def dr(self, volcano: str, start: datetime, end: datetime, station: str | None = None) -> list[DrRow]:
        """Minutes in range."""
        with self._lock:
            rows = [
                r
                for (v, s, t), r in self._dr.items()
                if v == volcano and start <= t < end and (station is None or s == station)
            ]
        return sorted(rows, key=lambda r: (r.time, r.station))

    def put_calibration(self, c: Calibration) -> None:
        """Create or replace."""
        with self._lock:
            self._cal[c.id] = replace(c)

    def calibration(self, cal_id: str) -> Calibration | None:
        """One calibration (a copy)."""
        with self._lock:
            c = self._cal.get(cal_id)
        return replace(c) if c else None

    def calibrations(self, volcano: str | None, limit: int = 100) -> list[Calibration]:
        """Newest first."""
        with self._lock:
            rows = [replace(c) for c in self._cal.values() if volcano is None or c.volcano == volcano]
        return sorted(rows, key=lambda c: c.created_at, reverse=True)[:limit]

    def claim_calibration(self) -> Calibration | None:
        """The oldest queued one, now running."""
        with self._lock:
            queued = sorted((c for c in self._cal.values() if c.status == "queued"), key=lambda c: c.created_at)
            if not queued:
                return None
            queued[0].status = "running"
            return replace(queued[0])

    def audit(self, actor: str, action: str, resource: str, detail: str = "") -> None:
        """Keep the record."""
        with self._lock:
            self.audits.append((actor, action, resource, detail))


def _f(v: Any) -> float:  # noqa: ANN401
    return float(v)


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

    _LOC = (
        "volcano, time, window_s, lat, lon, e_m, n_m, elevation_m, a0, misfit, stations, semi_major_m, semi_minor_m,"
        " azimuth_deg, at_edge, signature, amplitudes"
    )

    @staticmethod
    def _loc(r: Any) -> Location:  # noqa: ANN401
        return Location(
            r[0], r[1], int(r[2]), _f(r[3]), _f(r[4]), _f(r[5]), _f(r[6]), _f(r[7]), _f(r[8]), _f(r[9]), int(r[10]),
            _f(r[11]), _f(r[12]), _f(r[13]), bool(r[14]), r[15], dict(r[16] or {}),
        )  # fmt: skip

    def put_locations(self, rows: list[Location]) -> None:
        """Upsert windows."""
        if not rows:
            return
        with self._conn() as c, c.cursor() as cur:
            cur.executemany(
                f"INSERT INTO locations ({self._LOC}) VALUES ({', '.join(['%s'] * 17)}) "
                "ON CONFLICT (volcano, time) DO UPDATE SET window_s = EXCLUDED.window_s, lat = EXCLUDED.lat, "
                "lon = EXCLUDED.lon, e_m = EXCLUDED.e_m, n_m = EXCLUDED.n_m, elevation_m = EXCLUDED.elevation_m, "
                "a0 = EXCLUDED.a0, misfit = EXCLUDED.misfit, stations = EXCLUDED.stations, "
                "semi_major_m = EXCLUDED.semi_major_m, semi_minor_m = EXCLUDED.semi_minor_m, "
                "azimuth_deg = EXCLUDED.azimuth_deg, at_edge = EXCLUDED.at_edge, signature = EXCLUDED.signature, "
                "amplitudes = EXCLUDED.amplitudes",
                [
                    (
                        r.volcano, r.time, r.window_s, r.lat, r.lon, r.e_m, r.n_m, r.elevation_m, r.a0, r.misfit,
                        r.stations, r.semi_major_m, r.semi_minor_m, r.azimuth_deg, r.at_edge, r.signature,
                        self._json(r.amplitudes),
                    )
                    for r in rows
                ],
            )  # fmt: skip

    def locations(self, volcano: str, start: datetime, end: datetime, limit: int = 20000) -> list[Location]:
        """Windows in range, the newest limit of them."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {self._LOC} FROM (SELECT * FROM locations WHERE volcano = %s AND time >= %s AND time < %s "
                "ORDER BY time DESC LIMIT %s) x ORDER BY time",
                (volcano, start, end, limit),
            ).fetchall()
        return [self._loc(r) for r in rows]

    def location_at(self, volcano: str, t: datetime) -> Location | None:
        """The window at or before t."""
        with self._conn() as c:
            r = c.execute(
                f"SELECT {self._LOC} FROM locations WHERE volcano = %s AND time <= %s ORDER BY time DESC LIMIT 1",
                (volcano, t),
            ).fetchone()
        return self._loc(r) if r else None

    def put_dr(self, rows: list[DrRow]) -> None:
        """Upsert minutes."""
        if not rows:
            return
        with self._conn() as c, c.cursor() as cur:
            cur.executemany(
                "INSERT INTO dr (volcano, station, time, body_cm2, surface_cm2, distance_m, located) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (volcano, station, time) DO UPDATE SET "
                "body_cm2 = EXCLUDED.body_cm2, surface_cm2 = EXCLUDED.surface_cm2, "
                "distance_m = EXCLUDED.distance_m, located = EXCLUDED.located",
                [(r.volcano, r.station, r.time, r.body_cm2, r.surface_cm2, r.distance_m, r.located) for r in rows],
            )

    def dr(self, volcano: str, start: datetime, end: datetime, station: str | None = None) -> list[DrRow]:
        """Minutes in range."""
        q = (
            "SELECT volcano, station, time, body_cm2, surface_cm2, distance_m, located FROM dr "
            "WHERE volcano = %s AND time >= %s AND time < %s"
        )
        args: list[Any] = [volcano, start, end]
        if station:
            q += " AND station = %s"
            args.append(station)
        with self._conn() as c:
            rows = c.execute(q + " ORDER BY time, station", args).fetchall()
        return [DrRow(r[0], r[1], r[2], _f(r[3]), _f(r[4]), _f(r[5]), bool(r[6])) for r in rows]

    _CAL = (
        "id, volcano, events, params, status, review, created_by, created_at, factors, per_event, previous, error,"
        " finished_at, reviewed_by, reviewed_at, note"
    )

    @staticmethod
    def _cal(r: Any) -> Calibration:  # noqa: ANN401
        return Calibration(
            r[0], r[1], list(r[2]), dict(r[3]), r[4], r[5], r[6], r[7], dict(r[8]), list(r[9]), dict(r[10]),
            r[11], r[12], r[13], r[14], r[15],
        )  # fmt: skip

    def put_calibration(self, c: Calibration) -> None:
        """Upsert."""
        vals = (
            c.id, c.volcano, self._json(c.events), self._json(c.params), c.status, c.review, c.created_by,
            c.created_at, self._json(c.factors), self._json(c.per_event), self._json(c.previous), c.error,
            c.finished_at, c.reviewed_by, c.reviewed_at, c.note,
        )  # fmt: skip
        with self._conn() as conn:
            conn.execute(
                f"INSERT INTO calibrations ({self._CAL}) VALUES ({', '.join(['%s'] * 16)}) ON CONFLICT (id) DO UPDATE "
                "SET status = EXCLUDED.status, review = EXCLUDED.review, factors = EXCLUDED.factors, "
                "per_event = EXCLUDED.per_event, previous = EXCLUDED.previous, error = EXCLUDED.error, "
                "finished_at = EXCLUDED.finished_at, reviewed_by = EXCLUDED.reviewed_by, "
                "reviewed_at = EXCLUDED.reviewed_at, note = EXCLUDED.note",
                vals,
            )

    def calibration(self, cal_id: str) -> Calibration | None:
        """One calibration."""
        with self._conn() as c:
            r = c.execute(f"SELECT {self._CAL} FROM calibrations WHERE id = %s", (cal_id,)).fetchone()
        return self._cal(r) if r else None

    def calibrations(self, volcano: str | None, limit: int = 100) -> list[Calibration]:
        """Newest first."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {self._CAL} FROM calibrations WHERE (%s::text IS NULL OR volcano = %s) "
                "ORDER BY created_at DESC LIMIT %s",
                (volcano, volcano, limit),
            ).fetchall()
        return [self._cal(r) for r in rows]

    def claim_calibration(self) -> Calibration | None:
        """The oldest queued one, now running (skipping rows another replica holds)."""
        with self._conn() as c:
            r = c.execute(
                f"UPDATE calibrations SET status = 'running' WHERE id = (SELECT id FROM calibrations "
                "WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) "
                f"RETURNING {self._CAL}"
            ).fetchone()
        return self._cal(r) if r else None

    def audit(self, actor: str, action: str, resource: str, detail: str = "") -> None:
        """Record who changed what."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO audit (actor, action, resource, detail) VALUES (%s, %s, %s, %s)",
                (actor, action, "//asl.kaldera.io/" + resource, detail),
            )


def utcnow() -> datetime:
    """Now, in UTC."""
    return datetime.now(timezone.utc)
