"""Storage: daily solutions, tilt daily means, EDM measurements, events, model runs and the audit trail.

PgStore keeps them in Postgres; MemoryStore is the same contract in memory, for tests. Every change bumps a
version number, which the derived-product cache keys on, so a change to events, solutions or measurements
reaches every derived product at once (across replicas too).
"""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timezone
from typing import Any, Protocol


@dataclass
class Solution:
    """One daily position, mm in the global frame relative to the station's reference coordinates."""

    station: str
    day: date
    product: str
    source: str
    e: float
    n: float
    u: float
    se: float
    sn: float
    su: float
    fix_rate: float
    rms_mm: float
    satellites: int
    epochs: int
    engine: str
    engine_version: str
    products: dict[str, str]
    processed_at: datetime
    xyz: tuple[float, float, float] | None = None


@dataclass
class TiltDay:
    """One day's mean raw tilt in the instrument's axes (µrad) and the sensor temperature (°C)."""

    station: str
    day: date
    x: float
    y: float
    temperature: float | None
    samples: int
    source: str
    processed_at: datetime


@dataclass
class Event:
    """An annotation."""

    id: str
    kind: str
    at: datetime
    stations: list[str]
    title: str
    notes: str
    step: bool
    created_by: str
    created_at: datetime
    updated_at: datetime
    volcano: str


@dataclass
class Measurement:
    """An EDM slope distance."""

    id: str
    line_id: str
    measured_at: datetime
    distance_m: float
    sigma_mm: float
    temperature_c: float | None
    pressure_hpa: float | None
    campaign: str
    notes: str
    recorded_by: str
    source: str
    deleted: bool = False


@dataclass
class ModelRow:
    """A stored model run: its document, title, notes and whether it is preferred."""

    id: str
    run: dict[str, Any]
    title: str
    notes: str
    preferred: bool
    created_at: datetime
    volcano: str


@dataclass
class Job:
    """Attempts at solving a station's day."""

    station: str
    day: date
    attempts: int = 0
    last_error: str = ""
    next_try_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))


class Conflict(Exception):
    """A rule refused the change (409)."""


class Store(Protocol):
    """What the service keeps."""

    def ping(self) -> None:
        """Raise when the store cannot be reached."""

    def version(self) -> int:
        """A number that changes with every change to the data."""

    def meta(self, key: str) -> str | None:
        """A stored setting."""

    def set_meta(self, key: str, value: str) -> None:
        """Store a setting (not a data change)."""

    def solutions(self, station: str) -> list[Solution]:
        """Every solution of a station, oldest first."""

    def latest_solutions(self) -> dict[str, Solution]:
        """Each station's newest solution."""

    def put_solution(self, s: Solution) -> bool:
        """Store a day's solution: a final one replaces any, a rapid one only a rapid one. True when stored."""

    def put_solutions(self, rows: list[Solution]) -> int:
        """put_solution for many, in one transaction; returns how many were stored."""

    def solution_product(self, station: str, day: date) -> str | None:
        """The product tier stored for the day, or None."""

    def rapid_days(self, before: date) -> list[tuple[str, date]]:
        """Days still solved with rapid products, up to the day before."""

    def reference(self, station: str) -> tuple[float, float, float] | None:
        """The station's reference ECEF coordinates."""

    def set_reference(self, station: str, xyz: tuple[float, float, float]) -> tuple[float, float, float]:
        """Set them unless set; returns the stored ones."""

    def job(self, station: str, day: date) -> Job | None:
        """The attempts at a day."""

    def put_job(self, j: Job) -> None:
        """Record attempts."""

    def tilt(self, station: str) -> list[TiltDay]:
        """A tiltmeter's daily means, oldest first."""

    def put_tilt(self, t: TiltDay) -> None:
        """Store a day's mean."""

    def events(self, volcano: str) -> list[Event]:
        """A volcano's events, oldest first."""

    def event(self, event_id: str) -> Event | None:
        """One event."""

    def put_event(self, e: Event, actor: str, action: str, via: str = "") -> None:
        """Insert or replace an event, with an audit record, refusing a second step at a station of its volcano on
        one UTC day."""

    def delete_event(self, event_id: str, actor: str, via: str = "") -> bool:
        """Delete an event; False when there is none."""

    def measurements(self, line_id: str) -> list[Measurement]:
        """A line's measurements (not deleted), oldest first."""

    def measurement(self, measurement_id: str) -> Measurement | None:
        """One measurement, deleted or not."""

    def put_measurement(self, m: Measurement, actor: str, via: str = "") -> bool:
        """Insert a measurement unless its id exists; True when inserted."""

    def delete_measurement(self, line_id: str, measurement_id: str, actor: str, via: str = "") -> bool:
        """Mark a measurement deleted; False when there is none."""

    def models(self, volcano: str) -> list[ModelRow]:
        """A volcano's runs, newest first."""

    def model(self, model_id: str) -> ModelRow | None:
        """One run."""

    def put_model(self, m: ModelRow, actor: str, action: str, via: str = "") -> None:
        """Insert or replace a run."""

    def prefer_model(self, model_id: str, actor: str, via: str = "") -> ModelRow | None:
        """Make the run the only preferred one of its volcano."""

    def delete_model(self, model_id: str, actor: str, via: str = "") -> bool:
        """Delete a run that is not preferred; Conflict when it is."""

    def audit(self, actor: str, action: str, resource: str, detail: str = "", via: str = "") -> None:
        """Record a change."""


def _step_clash(events: list[Event], e: Event) -> Event | None:
    if not e.step:
        return None
    day = e.at.astimezone(timezone.utc).date()
    for o in events:
        if o.id == e.id or o.volcano != e.volcano or not o.step or o.at.astimezone(timezone.utc).date() != day:
            continue
        if not o.stations or not e.stations or set(o.stations) & set(e.stations):
            return o
    return None


def step_clash_message(o: Event) -> str:
    """The 409 message for a second step on the same day at a shared station."""
    day = o.at.astimezone(timezone.utc).date().isoformat()
    return f'"{o.title}" already places an offset on {day} at the same station'


class MemoryStore:
    """The store in memory."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._v = 0
        self._meta: dict[str, str] = {}
        self._sol: dict[str, dict[date, Solution]] = {}
        self._ref: dict[str, tuple[float, float, float]] = {}
        self._jobs: dict[tuple[str, date], Job] = {}
        self._tilt: dict[str, dict[date, TiltDay]] = {}
        self._events: dict[str, Event] = {}
        self._meas: dict[str, Measurement] = {}
        self._models: dict[str, ModelRow] = {}
        self.audit_log: list[tuple[str, str, str, str, str]] = []

    def _bump(self) -> None:
        self._v += 1

    def ping(self) -> None:
        """Always reachable."""

    def version(self) -> int:
        """The change counter."""
        return self._v

    def meta(self, key: str) -> str | None:
        """A stored setting."""
        return self._meta.get(key)

    def set_meta(self, key: str, value: str) -> None:
        """Store a setting."""
        self._meta[key] = value

    def solutions(self, station: str) -> list[Solution]:
        """Every solution of a station, oldest first."""
        with self._lock:
            return [self._sol[station][d] for d in sorted(self._sol.get(station, {}))]

    def latest_solutions(self) -> dict[str, Solution]:
        """Each station's newest solution."""
        with self._lock:
            return {k: v[max(v)] for k, v in self._sol.items() if v}

    def put_solution(self, s: Solution) -> bool:
        """Store a day's solution (final over rapid)."""
        with self._lock:
            cur = self._sol.get(s.station, {}).get(s.day)
            if cur is not None and cur.product == "final" and s.product == "rapid":
                return False
            self._sol.setdefault(s.station, {})[s.day] = s
            self._bump()
            return True

    def put_solutions(self, rows: list[Solution]) -> int:
        """Store many."""
        return sum(self.put_solution(r) for r in rows)

    def solution_product(self, station: str, day: date) -> str | None:
        """The tier stored for the day."""
        s = self._sol.get(station, {}).get(day)
        return s.product if s else None

    def rapid_days(self, before: date) -> list[tuple[str, date]]:
        """Days still on rapid products."""
        with self._lock:
            return sorted(
                (k, d) for k, v in self._sol.items() for d, s in v.items() if s.product == "rapid" and d < before
            )

    def reference(self, station: str) -> tuple[float, float, float] | None:
        """The reference coordinates."""
        return self._ref.get(station)

    def set_reference(self, station: str, xyz: tuple[float, float, float]) -> tuple[float, float, float]:
        """Set them once."""
        return self._ref.setdefault(station, xyz)

    def job(self, station: str, day: date) -> Job | None:
        """The attempts at a day."""
        return self._jobs.get((station, day))

    def put_job(self, j: Job) -> None:
        """Record attempts."""
        self._jobs[(j.station, j.day)] = j

    def tilt(self, station: str) -> list[TiltDay]:
        """Daily tilt means."""
        with self._lock:
            return [self._tilt[station][d] for d in sorted(self._tilt.get(station, {}))]

    def put_tilt(self, t: TiltDay) -> None:
        """Store a day's tilt."""
        with self._lock:
            self._tilt.setdefault(t.station, {})[t.day] = t
            self._bump()

    def events(self, volcano: str) -> list[Event]:
        """A volcano's events, oldest first."""
        with self._lock:
            return sorted((e for e in self._events.values() if e.volcano == volcano), key=lambda e: (e.at, e.id))

    def event(self, event_id: str) -> Event | None:
        """One event."""
        return self._events.get(event_id)

    def put_event(self, e: Event, actor: str, action: str, via: str = "") -> None:
        """Insert or replace, refusing a step clash."""
        with self._lock:
            clash = _step_clash(list(self._events.values()), e)
            if clash:
                raise Conflict(step_clash_message(clash))
            self._events[e.id] = e
            self._bump()
            self.audit(actor, action, f"events/{e.id}", e.title, via=via)

    def delete_event(self, event_id: str, actor: str, via: str = "") -> bool:
        """Delete an event."""
        with self._lock:
            if self._events.pop(event_id, None) is None:
                return False
            self._bump()
            self.audit(actor, "event.delete", f"events/{event_id}", via=via)
            return True

    def measurements(self, line_id: str) -> list[Measurement]:
        """A line's measurements."""
        with self._lock:
            rows = [m for m in self._meas.values() if m.line_id == line_id and not m.deleted]
            return sorted(rows, key=lambda m: (m.measured_at, m.id))

    def measurement(self, measurement_id: str) -> Measurement | None:
        """One measurement."""
        return self._meas.get(measurement_id)

    def put_measurement(self, m: Measurement, actor: str, via: str = "") -> bool:
        """Insert unless present."""
        with self._lock:
            if m.id in self._meas:
                return False
            self._meas[m.id] = m
            self._bump()
            if m.source == "manual":
                self.audit(
                    actor, "edm.record", f"edmLines/{m.line_id}/measurements/{m.id}", f"{m.distance_m} m", via=via
                )
            return True

    def delete_measurement(self, line_id: str, measurement_id: str, actor: str, via: str = "") -> bool:
        """Mark deleted."""
        with self._lock:
            m = self._meas.get(measurement_id)
            if m is None or m.deleted or m.line_id != line_id:
                return False
            self._meas[measurement_id] = replace(m, deleted=True)
            self._bump()
            self.audit(actor, "edm.delete", f"edmLines/{line_id}/measurements/{measurement_id}", via=via)
            return True

    def models(self, volcano: str) -> list[ModelRow]:
        """A volcano's runs, newest first."""
        with self._lock:
            rows = [m for m in self._models.values() if m.volcano == volcano]
            return sorted(rows, key=lambda m: m.created_at, reverse=True)

    def model(self, model_id: str) -> ModelRow | None:
        """One run."""
        return self._models.get(model_id)

    def put_model(self, m: ModelRow, actor: str, action: str, via: str = "") -> None:
        """Insert or replace."""
        with self._lock:
            self._models[m.id] = m
            self._bump()
            self.audit(actor, action, f"models/{m.id}", m.title, via=via)

    def prefer_model(self, model_id: str, actor: str, via: str = "") -> ModelRow | None:
        """Prefer one run."""
        with self._lock:
            m = self._models.get(model_id)
            if m is None:
                return None
            for k, v in self._models.items():
                if v.volcano == m.volcano:
                    self._models[k] = replace(v, preferred=k == model_id)
            self._bump()
            self.audit(actor, "model.prefer", f"models/{model_id}", via=via)
            return self._models[model_id]

    def delete_model(self, model_id: str, actor: str, via: str = "") -> bool:
        """Delete a run that is not preferred."""
        with self._lock:
            m = self._models.get(model_id)
            if m is None:
                return False
            if m.preferred:
                raise Conflict("the preferred model cannot be deleted: prefer another run first")
            del self._models[model_id]
            self._bump()
            self.audit(actor, "model.delete", f"models/{model_id}", via=via)
            return True

    def audit(self, actor: str, action: str, resource: str, detail: str = "", via: str = "") -> None:
        """Record a change."""
        self.audit_log.append((actor, via, action, "//deformation.kaldera.io/" + resource, detail))


class PgStore:
    """The store in Postgres (psycopg 3, a small connection pool of its own)."""

    def __init__(self, url: str, size: int = 4) -> None:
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

    def _bump(self, c: Any) -> None:  # noqa: ANN401
        c.execute("UPDATE meta SET value = (value::bigint + 1)::text WHERE key = 'version'")

    def _audit(self, c: Any, actor: str, action: str, resource: str, detail: str = "", via: str = "") -> None:  # noqa: ANN401
        c.execute(
            "INSERT INTO audit (actor, via, action, resource, detail) VALUES (%s, %s, %s, %s, %s)",
            (actor, via, action, "//deformation.kaldera.io/" + resource, detail),
        )

    def ping(self) -> None:
        """Raise when Postgres does not answer."""
        with self._conn() as c:
            c.execute("SELECT 1")

    def version(self) -> int:
        """The change counter."""
        with self._conn() as c:
            row = c.execute("SELECT value FROM meta WHERE key = 'version'").fetchone()
            return int(row[0]) if row else 0

    def meta(self, key: str) -> str | None:
        """A stored setting."""
        with self._conn() as c:
            row = c.execute("SELECT value FROM meta WHERE key = %s", (key,)).fetchone()
            return str(row[0]) if row else None

    def set_meta(self, key: str, value: str) -> None:
        """Store a setting."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                (key, value),
            )

    _SOL = (
        "station, day, product, source, e, n, u, se, sn, su, fix_rate, rms_mm, satellites, epochs, engine, "
        "engine_version, products, processed_at, x, y, z"
    )

    @staticmethod
    def _solution(r: tuple[Any, ...]) -> Solution:
        xyz = (float(r[18]), float(r[19]), float(r[20])) if r[18] is not None else None
        prod = r[16] if isinstance(r[16], dict) else json.loads(r[16])
        return Solution(*r[:16], products=prod, processed_at=r[17], xyz=xyz)  # type: ignore[misc]

    def solutions(self, station: str) -> list[Solution]:
        """Every solution of a station, oldest first."""
        with self._conn() as c:
            rows = c.execute(f"SELECT {self._SOL} FROM solutions WHERE station = %s ORDER BY day", (station,))
            return [self._solution(r) for r in rows.fetchall()]

    def latest_solutions(self) -> dict[str, Solution]:
        """Each station's newest solution."""
        with self._conn() as c:
            rows = c.execute(f"SELECT DISTINCT ON (station) {self._SOL} FROM solutions ORDER BY station, day DESC")
            return {r[0]: self._solution(r) for r in rows.fetchall()}

    def _upsert(self, c: Any, s: Solution) -> bool:  # noqa: ANN401
        x, y, z = s.xyz if s.xyz else (None, None, None)
        row = c.execute(
            f"INSERT INTO solutions ({self._SOL}) VALUES ({', '.join(['%s'] * 21)}) "
            "ON CONFLICT (station, day) DO UPDATE SET "
            + ", ".join(f"{k} = EXCLUDED.{k}" for k in self._SOL.replace(" ", "").split(",")[2:])
            + " WHERE solutions.product = 'rapid' OR EXCLUDED.product = 'final' RETURNING station",
            (
                s.station,
                s.day,
                s.product,
                s.source,
                s.e,
                s.n,
                s.u,
                s.se,
                s.sn,
                s.su,
                s.fix_rate,
                s.rms_mm,
                s.satellites,
                s.epochs,
                s.engine,
                s.engine_version,
                json.dumps(s.products),
                s.processed_at,
                x,
                y,
                z,
            ),
        ).fetchone()
        return row is not None

    def put_solution(self, s: Solution) -> bool:
        """Store a day's solution (final over rapid)."""
        return self.put_solutions([s]) == 1

    def put_solutions(self, rows: list[Solution]) -> int:
        """Store many in one transaction."""
        if not rows:
            return 0
        with self._conn() as c:
            n = sum(self._upsert(c, s) for s in rows)
            if n:
                self._bump(c)
            return n

    def solution_product(self, station: str, day: date) -> str | None:
        """The tier stored for the day."""
        with self._conn() as c:
            row = c.execute("SELECT product FROM solutions WHERE station = %s AND day = %s", (station, day)).fetchone()
            return str(row[0]) if row else None

    def rapid_days(self, before: date) -> list[tuple[str, date]]:
        """Days still on rapid products."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT station, day FROM solutions WHERE product = 'rapid' AND day < %s ORDER BY station, day",
                (before,),
            )
            return [(r[0], r[1]) for r in rows.fetchall()]

    def reference(self, station: str) -> tuple[float, float, float] | None:
        """The reference coordinates."""
        with self._conn() as c:
            row = c.execute("SELECT x, y, z FROM station_reference WHERE station = %s", (station,)).fetchone()
            return (float(row[0]), float(row[1]), float(row[2])) if row else None

    def set_reference(self, station: str, xyz: tuple[float, float, float]) -> tuple[float, float, float]:
        """Set them once."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO station_reference (station, x, y, z) VALUES (%s, %s, %s, %s) ON CONFLICT DO NOTHING",
                (station, *xyz),
            )
            row = c.execute("SELECT x, y, z FROM station_reference WHERE station = %s", (station,)).fetchone()
            return float(row[0]), float(row[1]), float(row[2])

    def job(self, station: str, day: date) -> Job | None:
        """The attempts at a day."""
        with self._conn() as c:
            row = c.execute(
                "SELECT attempts, last_error, next_try_at FROM gnss_jobs WHERE station = %s AND day = %s",
                (station, day),
            ).fetchone()
            return Job(station, day, row[0], row[1], row[2]) if row else None

    def put_job(self, j: Job) -> None:
        """Record attempts."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO gnss_jobs (station, day, attempts, last_error, next_try_at, updated_at) "
                "VALUES (%s, %s, %s, %s, %s, now()) ON CONFLICT (station, day) DO UPDATE SET attempts = "
                "EXCLUDED.attempts, last_error = EXCLUDED.last_error, next_try_at = EXCLUDED.next_try_at, "
                "updated_at = now()",
                (j.station, j.day, j.attempts, j.last_error[:2000], j.next_try_at),
            )

    def tilt(self, station: str) -> list[TiltDay]:
        """Daily tilt means."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT station, day, x, y, temperature, samples, source, processed_at FROM tilt_daily "
                "WHERE station = %s ORDER BY day",
                (station,),
            )
            return [TiltDay(*r) for r in rows.fetchall()]

    def put_tilt(self, t: TiltDay) -> None:
        """Store a day's tilt."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO tilt_daily (station, day, x, y, temperature, samples, source, processed_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (station, day) DO UPDATE SET x = EXCLUDED.x, "
                "y = EXCLUDED.y, temperature = EXCLUDED.temperature, samples = EXCLUDED.samples, "
                "source = EXCLUDED.source, processed_at = EXCLUDED.processed_at",
                (t.station, t.day, t.x, t.y, t.temperature, t.samples, t.source, t.processed_at),
            )
            self._bump(c)

    _EV = "id, kind, at, stations, title, notes, step, created_by, created_at, updated_at, volcano"

    def events(self, volcano: str) -> list[Event]:
        """A volcano's events, oldest first."""
        with self._conn() as c:
            rows = c.execute(f"SELECT {self._EV} FROM events WHERE volcano = %s ORDER BY at, id", (volcano,))
            return [Event(*r) for r in rows.fetchall()]

    def event(self, event_id: str) -> Event | None:
        """One event."""
        with self._conn() as c:
            row = c.execute(f"SELECT {self._EV} FROM events WHERE id = %s", (event_id,)).fetchone()
            return Event(*row) if row else None

    def put_event(self, e: Event, actor: str, action: str, via: str = "") -> None:
        """Insert or replace, refusing a step clash (serialised by a table lock)."""
        with self._conn() as c:
            c.execute("LOCK TABLE events IN SHARE ROW EXCLUSIVE MODE")
            rows = c.execute(f"SELECT {self._EV} FROM events WHERE step AND volcano = %s", (e.volcano,))
            others = [Event(*r) for r in rows.fetchall()]
            clash = _step_clash(others, e)
            if clash:
                raise Conflict(step_clash_message(clash))
            c.execute(
                f"INSERT INTO events ({self._EV}) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
                "ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, at = EXCLUDED.at, stations = EXCLUDED.stations, "
                "title = EXCLUDED.title, notes = EXCLUDED.notes, step = EXCLUDED.step, "
                "updated_at = EXCLUDED.updated_at",
                (
                    e.id,
                    e.kind,
                    e.at,
                    e.stations,
                    e.title,
                    e.notes,
                    e.step,
                    e.created_by,
                    e.created_at,
                    e.updated_at,
                    e.volcano,
                ),
            )
            self._bump(c)
            self._audit(c, actor, action, f"events/{e.id}", e.title, via=via)

    def delete_event(self, event_id: str, actor: str, via: str = "") -> bool:
        """Delete an event."""
        with self._conn() as c:
            if c.execute("DELETE FROM events WHERE id = %s RETURNING id", (event_id,)).fetchone() is None:
                return False
            self._bump(c)
            self._audit(c, actor, "event.delete", f"events/{event_id}", via=via)
            return True

    _M = (
        "id, line_id, measured_at, distance_m, sigma_mm, temperature_c, pressure_hpa, campaign, notes, recorded_by, "
        "source, deleted_at IS NOT NULL"
    )

    def measurements(self, line_id: str) -> list[Measurement]:
        """A line's measurements."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {self._M} FROM edm_measurements WHERE line_id = %s AND deleted_at IS NULL "
                "ORDER BY measured_at, id",
                (line_id,),
            )
            return [Measurement(*r) for r in rows.fetchall()]

    def measurement(self, measurement_id: str) -> Measurement | None:
        """One measurement."""
        with self._conn() as c:
            row = c.execute(f"SELECT {self._M} FROM edm_measurements WHERE id = %s", (measurement_id,)).fetchone()
            return Measurement(*row) if row else None

    def put_measurement(self, m: Measurement, actor: str, via: str = "") -> bool:
        """Insert unless present."""
        with self._conn() as c:
            row = c.execute(
                "INSERT INTO edm_measurements (id, line_id, measured_at, distance_m, sigma_mm, temperature_c, "
                "pressure_hpa, campaign, notes, recorded_by, source) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, "
                "%s, %s) ON CONFLICT (id) DO NOTHING RETURNING id",
                (
                    m.id,
                    m.line_id,
                    m.measured_at,
                    m.distance_m,
                    m.sigma_mm,
                    m.temperature_c,
                    m.pressure_hpa,
                    m.campaign,
                    m.notes,
                    m.recorded_by,
                    m.source,
                ),
            ).fetchone()
            if row is None:
                return False
            self._bump(c)
            if m.source == "manual":
                self._audit(
                    c, actor, "edm.record", f"edmLines/{m.line_id}/measurements/{m.id}", f"{m.distance_m} m", via=via
                )
            return True

    def delete_measurement(self, line_id: str, measurement_id: str, actor: str, via: str = "") -> bool:
        """Mark deleted."""
        with self._conn() as c:
            row = c.execute(
                "UPDATE edm_measurements SET deleted_at = now() WHERE id = %s AND line_id = %s AND deleted_at IS NULL "
                "RETURNING id",
                (measurement_id, line_id),
            ).fetchone()
            if row is None:
                return False
            self._bump(c)
            self._audit(c, actor, "edm.delete", f"edmLines/{line_id}/measurements/{measurement_id}", via=via)
            return True

    def _model(self, r: tuple[Any, ...]) -> ModelRow:
        run = r[1] if isinstance(r[1], dict) else json.loads(r[1])
        return ModelRow(r[0], run, r[2], r[3], r[4], r[5], r[6])

    _MR = "id, run, title, notes, preferred, created_at, volcano"

    def models(self, volcano: str) -> list[ModelRow]:
        """A volcano's runs, newest first."""
        with self._conn() as c:
            rows = c.execute(f"SELECT {self._MR} FROM models WHERE volcano = %s ORDER BY created_at DESC", (volcano,))
            return [self._model(r) for r in rows.fetchall()]

    def model(self, model_id: str) -> ModelRow | None:
        """One run."""
        with self._conn() as c:
            row = c.execute(f"SELECT {self._MR} FROM models WHERE id = %s", (model_id,)).fetchone()
            return self._model(row) if row else None

    def put_model(self, m: ModelRow, actor: str, action: str, via: str = "") -> None:
        """Insert or replace (the run document never changes after insert; title and notes may)."""
        with self._conn() as c:
            c.execute(
                f"INSERT INTO models ({self._MR}) VALUES (%s, %s, %s, %s, %s, %s, %s) "
                "ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, notes = EXCLUDED.notes",
                (m.id, json.dumps(m.run), m.title, m.notes, m.preferred, m.created_at, m.volcano),
            )
            self._bump(c)
            self._audit(c, actor, action, f"models/{m.id}", m.title, via=via)

    def prefer_model(self, model_id: str, actor: str, via: str = "") -> ModelRow | None:
        """Prefer one run."""
        with self._conn() as c:
            c.execute("LOCK TABLE models IN SHARE ROW EXCLUSIVE MODE")
            found = c.execute("SELECT volcano FROM models WHERE id = %s", (model_id,)).fetchone()
            if found is None:
                return None
            c.execute(
                "UPDATE models SET preferred = false WHERE preferred AND volcano = %s AND id <> %s",
                (found[0], model_id),
            )
            c.execute("UPDATE models SET preferred = true WHERE id = %s", (model_id,))
            self._bump(c)
            self._audit(c, actor, "model.prefer", f"models/{model_id}", via=via)
            row = c.execute(f"SELECT {self._MR} FROM models WHERE id = %s", (model_id,)).fetchone()
            return self._model(row)

    def delete_model(self, model_id: str, actor: str, via: str = "") -> bool:
        """Delete a run that is not preferred."""
        with self._conn() as c:
            row = c.execute("SELECT preferred FROM models WHERE id = %s FOR UPDATE", (model_id,)).fetchone()
            if row is None:
                return False
            if row[0]:
                raise Conflict("the preferred model cannot be deleted: prefer another run first")
            c.execute("DELETE FROM models WHERE id = %s", (model_id,))
            self._bump(c)
            self._audit(c, actor, "model.delete", f"models/{model_id}", via=via)
            return True

    def audit(self, actor: str, action: str, resource: str, detail: str = "", via: str = "") -> None:
        """Record a change."""
        with self._conn() as c:
            self._audit(c, actor, action, resource, detail, via=via)
