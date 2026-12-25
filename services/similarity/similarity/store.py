"""What the service keeps: in Postgres (the service's own database) or in memory (tests, trials)."""

from __future__ import annotations

import json
import secrets
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any, ClassVar, Protocol

import numpy as np

from .xcorr import Array

FLOOR = 0.5  # pairs below this are not stored; thresholds start here


def new_id(prefix: str) -> str:
    """A short random id with a kind prefix."""
    return f"{prefix}-{secrets.token_hex(5)}"


def pack(x: Array, dtype: str = "<f4") -> bytes:
    """Samples as little-endian floats."""
    return np.asarray(x, dtype=dtype).tobytes()


def unpack(b: bytes, dtype: str = "<f4") -> Array:
    """The samples back as float64."""
    return np.frombuffer(b, dtype=dtype).astype(np.float64)


@dataclass
class EventRow:
    """A catalogue event the service has processed."""

    id: str
    volcano: str
    time: datetime
    duration_s: float
    type: str
    magnitude: float | None
    amplitude: float | None
    latitude: float | None
    longitude: float | None
    depth_km: float | None
    version: int
    signature: str


@dataclass
class Window:
    """One event's band-passed window at one reference station."""

    station: str
    sid: str
    start: datetime
    anchor: datetime
    rate: float
    predicted: bool
    samples: Array


@dataclass
class Pair:
    """Two events' correlation (a < b)."""

    volcano: str
    a: str
    b: str
    cc: float
    stations: int
    station_cc: dict[str, float]
    lags: dict[str, float]


@dataclass
class Family:
    """A family as stored; members are kept apart."""

    id: str
    volcano: str
    seq: int
    created_at: datetime
    label: str = ""
    note: str = ""
    master: str | None = None
    merged_into: str | None = None
    ended_at: datetime | None = None
    updated_by: str = ""
    updated_at: datetime | None = None


@dataclass
class Channel:
    """One station of a template: its window starts offset_s after the template's reference time."""

    station: str
    sid: str
    offset_s: float
    samples: Array


@dataclass
class Template:
    """Waveforms to scan continuous data with."""

    id: str
    volcano: str
    name: str
    source: str  # family or event
    family_id: str | None
    event_id: str | None
    active: bool
    ref_time: datetime
    duration_s: float
    rate: float
    signature: str
    channels: list[Channel]
    created_by: str
    created_at: datetime
    updated_at: datetime


@dataclass
class Run:
    """A template-matching run: a batch over a range, or a volcano's continuous scan."""

    id: str
    volcano: str
    mode: str
    templates: list[str]
    start: datetime
    end: datetime
    post: bool
    status: str
    created_by: str
    created_at: datetime
    progress: float = 0.0
    cursor: datetime | None = None
    stats: dict[str, Any] = field(default_factory=dict)
    error: str = ""
    started_at: datetime | None = None
    finished_at: datetime | None = None


@dataclass
class Detection:
    """A template's match in continuous data."""

    id: str
    run_id: str
    template_id: str
    volcano: str
    family_id: str | None
    time: datetime
    cc: float
    threshold: float
    mad: float
    stations: int
    station_cc: dict[str, float]
    amplitude_ratio: float | None
    event_id: str | None
    outcome: str
    created_at: datetime


@dataclass
class Trace:
    """A stretch of a run's stacked correlation for one template."""

    run_id: str
    template_id: str
    start: datetime
    step_s: float
    threshold: float
    values: Array


@dataclass
class AlarmRecord:
    """When a family's rate alarm began and ended."""

    id: int
    key: str
    volcano: str
    family_id: str
    peak: float
    since: datetime
    ended_at: datetime | None


class Conflict(Exception):
    """A change that the current state does not allow (409)."""


class Store(Protocol):
    """Where everything lives."""

    def ping(self) -> None: ...  # noqa: D102
    def meta(self, key: str) -> str | None: ...  # noqa: D102
    def set_meta(self, key: str, value: str) -> None: ...  # noqa: D102
    def audit(self, actor: str, action: str, resource: str, detail: str = "") -> None: ...  # noqa: D102

    def put_event(self, ev: EventRow, windows: list[Window]) -> None: ...  # noqa: D102
    def event(self, event_id: str) -> EventRow | None: ...  # noqa: D102
    def delete_event(self, event_id: str) -> None: ...  # noqa: D102
    def set_magnitude(self, event_id: str, magnitude: float | None) -> None: ...  # noqa: D102
    def events(self, volcano: str, start: datetime, end: datetime) -> list[EventRow]: ...  # noqa: D102
    def events_by_id(self, ids: list[str]) -> dict[str, EventRow]: ...  # noqa: D102
    def windows(self, ids: list[str]) -> dict[str, dict[str, Window]]: ...  # noqa: D102
    def put_pairs(self, pairs: list[Pair]) -> None: ...  # noqa: D102
    def pairs(self, volcano: str, min_cc: float) -> list[Pair]: ...  # noqa: D102
    def pairs_among(self, ids: list[str]) -> list[Pair]: ...  # noqa: D102
    def pairs_of(self, event_id: str) -> list[Pair]: ...  # noqa: D102

    def families(self, volcano: str | None, live: bool = True) -> list[Family]: ...  # noqa: D102
    def family(self, family_id: str) -> Family | None: ...  # noqa: D102
    def memberships(self, volcano: str) -> dict[str, str]: ...  # noqa: D102
    def members(self, family_id: str) -> list[str]: ...  # noqa: D102
    def save_families(  # noqa: D102
        self, volcano: str, fams: dict[str, set[str]], gone: dict[str, str | None], masters: dict[str, str]
    ) -> None: ...
    def patch_family(self, family_id: str, label: str | None, note: str | None, by: str) -> Family: ...  # noqa: D102

    def put_template(self, t: Template) -> None: ...  # noqa: D102
    def template(self, template_id: str) -> Template | None: ...  # noqa: D102
    def templates(self, volcano: str | None) -> list[Template]: ...  # noqa: D102
    def update_template(self, template_id: str, name: str | None, active: bool | None) -> Template: ...  # noqa: D102
    def delete_template(self, template_id: str) -> None: ...  # noqa: D102

    def put_run(self, r: Run) -> None: ...  # noqa: D102
    def run(self, run_id: str) -> Run | None: ...  # noqa: D102
    def runs(self, volcano: str | None, limit: int = 100) -> list[Run]: ...  # noqa: D102
    def claim_run(self) -> Run | None: ...  # noqa: D102
    def update_run(self, run_id: str, **changes: Any) -> Run: ...  # noqa: D102, ANN401

    def add_detection(self, d: Detection, tolerance_s: float) -> bool: ...  # noqa: D102
    def set_outcome(self, detection_id: str, event_id: str | None, outcome: str) -> None: ...  # noqa: D102
    def detections(  # noqa: D102
        self,
        volcano: str | None = None,
        run_id: str | None = None,
        template_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        limit: int = 5000,
    ) -> list[Detection]: ...
    def put_trace(self, t: Trace) -> None: ...  # noqa: D102
    def traces(self, run_id: str, template_id: str, start: datetime, end: datetime) -> list[Trace]: ...  # noqa: D102

    def open_alarm(self, key: str, volcano: str, family_id: str, peak: float, since: datetime) -> None: ...  # noqa: D102
    def close_alarm(self, key: str, at: datetime) -> None: ...  # noqa: D102
    def alarm_history(self, volcano: str | None, limit: int = 50) -> list[AlarmRecord]: ...  # noqa: D102


def _now() -> datetime:
    return datetime.now(timezone.utc)


class MemoryStore:
    """Everything in memory."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._meta: dict[str, str] = {}
        self._events: dict[str, EventRow] = {}
        self._windows: dict[str, dict[str, Window]] = {}
        self._pairs: dict[tuple[str, str], Pair] = {}
        self._families: dict[str, Family] = {}
        self._members: dict[str, str] = {}
        self._joined: dict[str, datetime] = {}
        self._templates: dict[str, Template] = {}
        self._runs: dict[str, Run] = {}
        self._detections: dict[str, Detection] = {}
        self._traces: dict[tuple[str, str, datetime], Trace] = {}
        self._alarms: list[AlarmRecord] = []
        self._seq = 0
        self.audits: list[tuple[str, str, str, str]] = []

    def ping(self) -> None:
        """Always answers."""

    def meta(self, key: str) -> str | None:
        """A stored value."""
        with self._lock:
            return self._meta.get(key)

    def set_meta(self, key: str, value: str) -> None:
        """Store a value."""
        with self._lock:
            self._meta[key] = value

    def audit(self, actor: str, action: str, resource: str, detail: str = "") -> None:
        """Record who changed what."""
        with self._lock:
            self.audits.append((actor, action, resource, detail))

    def put_event(self, ev: EventRow, windows: list[Window]) -> None:
        """Store an event with its windows, replacing what was kept (and its pairs) before."""
        with self._lock:
            if ev.id in self._events:
                self._pairs = {k: p for k, p in self._pairs.items() if ev.id not in k}
            self._events[ev.id] = replace(ev)
            self._windows[ev.id] = {w.station: w for w in windows}

    def event(self, event_id: str) -> EventRow | None:
        """One event."""
        with self._lock:
            e = self._events.get(event_id)
            return replace(e) if e else None

    def delete_event(self, event_id: str) -> None:
        """Forget an event, its windows, pairs and membership."""
        with self._lock:
            self._events.pop(event_id, None)
            self._windows.pop(event_id, None)
            self._members.pop(event_id, None)
            self._pairs = {k: p for k, p in self._pairs.items() if event_id not in k}

    def set_magnitude(self, event_id: str, magnitude: float | None) -> None:
        """An event's magnitude as the catalogue has it now."""
        with self._lock:
            if event_id in self._events:
                self._events[event_id].magnitude = magnitude

    def events(self, volcano: str, start: datetime, end: datetime) -> list[EventRow]:
        """A volcano's events in [start, end), oldest first."""
        with self._lock:
            out = [replace(e) for e in self._events.values() if e.volcano == volcano and start <= e.time < end]
        return sorted(out, key=lambda e: (e.time, e.id))

    def events_by_id(self, ids: list[str]) -> dict[str, EventRow]:
        """Events by id (unknown ones left out)."""
        with self._lock:
            return {i: replace(self._events[i]) for i in ids if i in self._events}

    def windows(self, ids: list[str]) -> dict[str, dict[str, Window]]:
        """Each event's windows by station."""
        with self._lock:
            return {i: dict(self._windows[i]) for i in ids if i in self._windows}

    def put_pairs(self, pairs: list[Pair]) -> None:
        """Store pairs (replacing the same pair)."""
        with self._lock:
            for p in pairs:
                self._pairs[(p.a, p.b)] = deepcopy(p)

    def pairs(self, volcano: str, min_cc: float) -> list[Pair]:
        """A volcano's pairs at or above min_cc."""
        with self._lock:
            return [deepcopy(p) for p in self._pairs.values() if p.volcano == volcano and p.cc >= min_cc]

    def pairs_among(self, ids: list[str]) -> list[Pair]:
        """The pairs between these events."""
        s = set(ids)
        with self._lock:
            return [deepcopy(p) for p in self._pairs.values() if p.a in s and p.b in s]

    def pairs_of(self, event_id: str) -> list[Pair]:
        """One event's pairs."""
        with self._lock:
            return [deepcopy(p) for k, p in self._pairs.items() if event_id in k]

    def families(self, volcano: str | None, live: bool = True) -> list[Family]:
        """Families (live: those with members now), oldest first."""
        with self._lock:
            out = [
                replace(f)
                for f in self._families.values()
                if (volcano is None or f.volcano == volcano)
                and (not live or (f.merged_into is None and f.ended_at is None))
            ]
        return sorted(out, key=lambda f: f.seq)

    def family(self, family_id: str) -> Family | None:
        """One family."""
        with self._lock:
            f = self._families.get(family_id)
            return replace(f) if f else None

    def memberships(self, volcano: str) -> dict[str, str]:
        """Event id -> family id, for a volcano."""
        with self._lock:
            return {e: f for e, f in self._members.items() if self._families[f].volcano == volcano}

    def members(self, family_id: str) -> list[str]:
        """A family's events."""
        with self._lock:
            return sorted(e for e, f in self._members.items() if f == family_id)

    def save_families(
        self, volcano: str, fams: dict[str, set[str]], gone: dict[str, str | None], masters: dict[str, str]
    ) -> None:
        """Make the volcano's families these (new ids are created), and record what became of the others."""
        with self._lock:
            now = _now()
            for fid, members in fams.items():
                if fid not in self._families:
                    self._seq += 1
                    self._families[fid] = Family(fid, volcano, self._seq, now, updated_at=now)
                f = self._families[fid]
                f.master, f.merged_into, f.ended_at = masters.get(fid), None, None
                for e in members:
                    if self._members.get(e) != fid:
                        self._joined[e] = now
                    self._members[e] = fid
            for fid, into in gone.items():
                f = self._families[fid]
                f.merged_into, f.ended_at = into, now
            keep = {e for m in fams.values() for e in m}
            for e in [e for e, f in self._members.items() if self._families[f].volcano == volcano and e not in keep]:
                del self._members[e]

    def patch_family(self, family_id: str, label: str | None, note: str | None, by: str) -> Family:
        """Change a family's label or note."""
        with self._lock:
            f = self._families[family_id]
            if label is not None:
                f.label = label
            if note is not None:
                f.note = note
            f.updated_by, f.updated_at = by, _now()
            return replace(f)

    def joined(self, event_id: str) -> datetime | None:
        """When an event joined its family."""
        with self._lock:
            return self._joined.get(event_id)

    def put_template(self, t: Template) -> None:
        """Store a new template."""
        with self._lock:
            self._templates[t.id] = deepcopy(t)

    def template(self, template_id: str) -> Template | None:
        """One template."""
        with self._lock:
            t = self._templates.get(template_id)
            return deepcopy(t) if t else None

    def templates(self, volcano: str | None) -> list[Template]:
        """Templates, newest first."""
        with self._lock:
            out = [deepcopy(t) for t in self._templates.values() if volcano is None or t.volcano == volcano]
        return sorted(out, key=lambda t: t.created_at, reverse=True)

    def update_template(self, template_id: str, name: str | None, active: bool | None) -> Template:
        """Rename, activate or deactivate a template."""
        with self._lock:
            t = self._templates[template_id]
            if name is not None:
                t.name = name
            if active is not None:
                t.active = active
            t.updated_at = _now()
            return deepcopy(t)

    def delete_template(self, template_id: str) -> None:
        """Remove a template (its detections stay)."""
        with self._lock:
            self._templates.pop(template_id, None)

    def put_run(self, r: Run) -> None:
        """Store a new run."""
        with self._lock:
            self._runs[r.id] = deepcopy(r)

    def run(self, run_id: str) -> Run | None:
        """One run."""
        with self._lock:
            r = self._runs.get(run_id)
            return deepcopy(r) if r else None

    def runs(self, volcano: str | None, limit: int = 100) -> list[Run]:
        """Runs, newest first."""
        with self._lock:
            out = [deepcopy(r) for r in self._runs.values() if volcano is None or r.volcano == volcano]
        return sorted(out, key=lambda r: r.created_at, reverse=True)[:limit]

    def claim_run(self) -> Run | None:
        """The oldest queued batch run, now running."""
        with self._lock:
            queued = sorted((r for r in self._runs.values() if r.status == "queued"), key=lambda r: r.created_at)
            if not queued:
                return None
            r = queued[0]
            r.status, r.started_at = "running", _now()
            return deepcopy(r)

    def update_run(self, run_id: str, **changes: Any) -> Run:  # noqa: ANN401
        """Change a run's fields."""
        with self._lock:
            r = self._runs[run_id]
            for k, v in changes.items():
                setattr(r, k, v)
            return deepcopy(r)

    def add_detection(self, d: Detection, tolerance_s: float) -> bool:
        """Store a detection unless the template already has one within tolerance_s."""
        with self._lock:
            for x in self._detections.values():
                if x.template_id == d.template_id and abs((x.time - d.time).total_seconds()) < tolerance_s:
                    return False
            self._detections[d.id] = deepcopy(d)
            return True

    def set_outcome(self, detection_id: str, event_id: str | None, outcome: str) -> None:
        """What became of a detection in the catalogue."""
        with self._lock:
            d = self._detections[detection_id]
            d.event_id, d.outcome = event_id, outcome

    def detections(
        self,
        volcano: str | None = None,
        run_id: str | None = None,
        template_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        limit: int = 5000,
    ) -> list[Detection]:
        """Detections matching every filter given, oldest first."""
        with self._lock:
            out = [
                deepcopy(d)
                for d in self._detections.values()
                if (volcano is None or d.volcano == volcano)
                and (run_id is None or d.run_id == run_id)
                and (template_id is None or d.template_id == template_id)
                and (start is None or d.time >= start)
                and (end is None or d.time < end)
            ]
        return sorted(out, key=lambda d: d.time)[:limit]

    def put_trace(self, t: Trace) -> None:
        """Store a stretch of correlation."""
        with self._lock:
            self._traces[(t.run_id, t.template_id, t.start)] = deepcopy(t)

    def traces(self, run_id: str, template_id: str, start: datetime, end: datetime) -> list[Trace]:
        """The stretches overlapping [start, end), in time order."""
        with self._lock:
            out = [
                deepcopy(t)
                for (r, tid, s), t in self._traces.items()
                if r == run_id
                and tid == template_id
                and s < end
                and s.timestamp() + len(t.values) * t.step_s > start.timestamp()
            ]
        return sorted(out, key=lambda t: t.start)

    def open_alarm(self, key: str, volcano: str, family_id: str, peak: float, since: datetime) -> None:
        """Record an alarm's onset, or raise its peak while it lasts."""
        with self._lock:
            for a in self._alarms:
                if a.key == key and a.ended_at is None:
                    a.peak = max(a.peak, peak)
                    return
            self._alarms.append(AlarmRecord(len(self._alarms) + 1, key, volcano, family_id, peak, since, None))

    def close_alarm(self, key: str, at: datetime) -> None:
        """Record an alarm's end."""
        with self._lock:
            for a in self._alarms:
                if a.key == key and a.ended_at is None:
                    a.ended_at = at

    def alarm_history(self, volcano: str | None, limit: int = 50) -> list[AlarmRecord]:
        """Onsets and ends, newest first."""
        with self._lock:
            out = [replace(a) for a in self._alarms if volcano is None or a.volcano == volcano]
        return sorted(out, key=lambda a: a.since, reverse=True)[:limit]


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

    def meta(self, key: str) -> str | None:
        """A stored value."""
        with self._conn() as c:
            row = c.execute("SELECT value FROM meta WHERE key = %s", (key,)).fetchone()
        return str(row[0]) if row else None

    def set_meta(self, key: str, value: str) -> None:
        """Store a value."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                (key, value),
            )

    def audit(self, actor: str, action: str, resource: str, detail: str = "") -> None:
        """Record who changed what."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO audit (actor, action, resource, detail) VALUES (%s, %s, %s, %s)",
                (actor, action, "//similarity.kaldera.io/" + resource, detail),
            )

    _EV = "id, volcano, time, duration_s, type, magnitude, amplitude, latitude, longitude, depth_km, version, signature"

    @staticmethod
    def _event(r: Any) -> EventRow:  # noqa: ANN401
        return EventRow(
            r[0], r[1], r[2], float(r[3]), r[4], _f(r[5]), _f(r[6]), _f(r[7]), _f(r[8]), _f(r[9]), int(r[10]), r[11]
        )

    def put_event(self, ev: EventRow, windows: list[Window]) -> None:
        """Store an event with its windows, replacing what was kept (and its pairs) before."""
        with self._conn() as c:
            c.execute("DELETE FROM pairs WHERE a = %s OR b = %s", (ev.id, ev.id))
            c.execute("DELETE FROM windows WHERE event_id = %s", (ev.id,))
            c.execute(
                f"INSERT INTO events ({self._EV}) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
                " ON CONFLICT (id) DO UPDATE SET time = EXCLUDED.time, duration_s = EXCLUDED.duration_s,"
                " type = EXCLUDED.type, magnitude = EXCLUDED.magnitude, amplitude = EXCLUDED.amplitude,"
                " latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, depth_km = EXCLUDED.depth_km,"
                " version = EXCLUDED.version, signature = EXCLUDED.signature, processed_at = now()",
                (
                    ev.id,
                    ev.volcano,
                    ev.time,
                    ev.duration_s,
                    ev.type,
                    ev.magnitude,
                    ev.amplitude,
                    ev.latitude,
                    ev.longitude,
                    ev.depth_km,
                    ev.version,
                    ev.signature,
                ),
            )
            for w in windows:
                c.execute(
                    "INSERT INTO windows (event_id, station, sid, start, anchor, rate, predicted, samples)"
                    " VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                    (ev.id, w.station, w.sid, w.start, w.anchor, w.rate, w.predicted, pack(w.samples)),
                )

    def event(self, event_id: str) -> EventRow | None:
        """One event."""
        with self._conn() as c:
            r = c.execute(f"SELECT {self._EV} FROM events WHERE id = %s", (event_id,)).fetchone()
        return self._event(r) if r else None

    def delete_event(self, event_id: str) -> None:
        """Forget an event, its windows, pairs and membership."""
        with self._conn() as c:
            c.execute("DELETE FROM events WHERE id = %s", (event_id,))

    def set_magnitude(self, event_id: str, magnitude: float | None) -> None:
        """An event's magnitude as the catalogue has it now."""
        with self._conn() as c:
            c.execute("UPDATE events SET magnitude = %s WHERE id = %s", (magnitude, event_id))

    def events(self, volcano: str, start: datetime, end: datetime) -> list[EventRow]:
        """A volcano's events in [start, end), oldest first."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {self._EV} FROM events WHERE volcano = %s AND time >= %s AND time < %s ORDER BY time, id",
                (volcano, start, end),
            ).fetchall()
        return [self._event(r) for r in rows]

    def events_by_id(self, ids: list[str]) -> dict[str, EventRow]:
        """Events by id (unknown ones left out)."""
        if not ids:
            return {}
        with self._conn() as c:
            rows = c.execute(f"SELECT {self._EV} FROM events WHERE id = ANY(%s)", (ids,)).fetchall()
        return {r[0]: self._event(r) for r in rows}

    def windows(self, ids: list[str]) -> dict[str, dict[str, Window]]:
        """Each event's windows by station."""
        if not ids:
            return {}
        out: dict[str, dict[str, Window]] = {}
        with self._conn() as c:
            rows = c.execute(
                "SELECT event_id, station, sid, start, anchor, rate, predicted, samples FROM windows"
                " WHERE event_id = ANY(%s)",
                (ids,),
            ).fetchall()
        for r in rows:
            out.setdefault(r[0], {})[r[1]] = Window(r[1], r[2], r[3], r[4], float(r[5]), bool(r[6]), unpack(r[7]))
        return out

    _PAIR = "volcano, a, b, cc, stations, station_cc, lags"

    @staticmethod
    def _pair(r: Any) -> Pair:  # noqa: ANN401
        return Pair(r[0], r[1], r[2], float(r[3]), int(r[4]), dict(r[5]), dict(r[6]))

    def put_pairs(self, pairs: list[Pair]) -> None:
        """Store pairs (replacing the same pair)."""
        if not pairs:
            return
        with self._conn() as c, c.cursor() as cur:
            cur.executemany(
                f"INSERT INTO pairs ({self._PAIR}) VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (a, b) DO UPDATE"
                " SET cc = EXCLUDED.cc, stations = EXCLUDED.stations, station_cc = EXCLUDED.station_cc,"
                " lags = EXCLUDED.lags",
                [(p.volcano, p.a, p.b, p.cc, p.stations, self._json(p.station_cc), self._json(p.lags)) for p in pairs],
            )

    def pairs(self, volcano: str, min_cc: float) -> list[Pair]:
        """A volcano's pairs at or above min_cc."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {self._PAIR} FROM pairs WHERE volcano = %s AND cc >= %s", (volcano, min_cc)
            ).fetchall()
        return [self._pair(r) for r in rows]

    def pairs_among(self, ids: list[str]) -> list[Pair]:
        """The pairs between these events."""
        if not ids:
            return []
        with self._conn() as c:
            rows = c.execute(f"SELECT {self._PAIR} FROM pairs WHERE a = ANY(%s) AND b = ANY(%s)", (ids, ids)).fetchall()
        return [self._pair(r) for r in rows]

    def pairs_of(self, event_id: str) -> list[Pair]:
        """One event's pairs."""
        with self._conn() as c:
            rows = c.execute(f"SELECT {self._PAIR} FROM pairs WHERE a = %s OR b = %s", (event_id, event_id)).fetchall()
        return [self._pair(r) for r in rows]

    _FAM = "id, volcano, seq, created_at, label, note, master, merged_into, ended_at, updated_by, updated_at"

    @staticmethod
    def _family(r: Any) -> Family:  # noqa: ANN401
        return Family(r[0], r[1], int(r[2]), r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10])

    def families(self, volcano: str | None, live: bool = True) -> list[Family]:
        """Families (live: those with members now), oldest first."""
        q = f"SELECT {self._FAM} FROM families WHERE (%s::text IS NULL OR volcano = %s)"
        if live:
            q += " AND merged_into IS NULL AND ended_at IS NULL"
        with self._conn() as c:
            rows = c.execute(q + " ORDER BY seq", (volcano, volcano)).fetchall()
        return [self._family(r) for r in rows]

    def family(self, family_id: str) -> Family | None:
        """One family."""
        with self._conn() as c:
            r = c.execute(f"SELECT {self._FAM} FROM families WHERE id = %s", (family_id,)).fetchone()
        return self._family(r) if r else None

    def memberships(self, volcano: str) -> dict[str, str]:
        """Event id -> family id, for a volcano."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT m.event_id, m.family_id FROM memberships m JOIN families f ON f.id = m.family_id"
                " WHERE f.volcano = %s",
                (volcano,),
            ).fetchall()
        return {r[0]: r[1] for r in rows}

    def members(self, family_id: str) -> list[str]:
        """A family's events."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT event_id FROM memberships WHERE family_id = %s ORDER BY event_id", (family_id,)
            ).fetchall()
        return [r[0] for r in rows]

    def save_families(
        self, volcano: str, fams: dict[str, set[str]], gone: dict[str, str | None], masters: dict[str, str]
    ) -> None:
        """Make the volcano's families these (new ids are created), and record what became of the others."""
        with self._conn() as c:
            c.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", ("similarity-families:" + volcano,))
            for fid in fams:
                c.execute(
                    "INSERT INTO families (id, volcano, master) VALUES (%s, %s, %s) ON CONFLICT (id) DO UPDATE"
                    " SET master = EXCLUDED.master, merged_into = NULL, ended_at = NULL",
                    (fid, volcano, masters.get(fid)),
                )
            for fid, into in gone.items():
                c.execute("UPDATE families SET merged_into = %s, ended_at = now() WHERE id = %s", (into, fid))
            keep = [e for m in fams.values() for e in m]
            c.execute(
                "DELETE FROM memberships m USING families f WHERE f.id = m.family_id AND f.volcano = %s"
                " AND NOT (m.event_id = ANY(%s))",
                (volcano, keep),
            )
            rows = [(e, fid) for fid, m in fams.items() for e in m]
            with c.cursor() as cur:
                cur.executemany(
                    "INSERT INTO memberships (event_id, family_id) VALUES (%s, %s) ON CONFLICT (event_id) DO UPDATE"
                    " SET family_id = EXCLUDED.family_id, joined_at = CASE WHEN memberships.family_id ="
                    " EXCLUDED.family_id THEN memberships.joined_at ELSE now() END",
                    rows,
                )

    def patch_family(self, family_id: str, label: str | None, note: str | None, by: str) -> Family:
        """Change a family's label or note."""
        with self._conn() as c:
            r = c.execute(
                f"UPDATE families SET label = COALESCE(%s, label), note = COALESCE(%s, note), updated_by = %s,"
                f" updated_at = now() WHERE id = %s RETURNING {self._FAM}",
                (label, note, by, family_id),
            ).fetchone()
        return self._family(r)

    _TPL = (
        "id, volcano, name, source, family_id, event_id, active, ref_time, duration_s, rate, signature, channels,"
        " created_by, created_at, updated_at"
    )

    def _templates_from(self, c: Any, rows: list[Any]) -> list[Template]:  # noqa: ANN401
        ids = [r[0] for r in rows]
        samples: dict[tuple[str, str], Array] = {}
        if ids:
            for tid, st, b in c.execute(
                "SELECT template_id, station, samples FROM template_samples WHERE template_id = ANY(%s)", (ids,)
            ).fetchall():
                samples[(tid, st)] = unpack(b)
        out = []
        for r in rows:
            chans = [
                Channel(
                    ch["station"], ch["sid"], float(ch["offset_s"]), samples.get((r[0], ch["station"]), np.zeros(0))
                )
                for ch in r[11]
            ]
            out.append(
                Template(
                    r[0],
                    r[1],
                    r[2],
                    r[3],
                    r[4],
                    r[5],
                    bool(r[6]),
                    r[7],
                    float(r[8]),
                    float(r[9]),
                    r[10],
                    chans,
                    r[12],
                    r[13],
                    r[14],
                )
            )
        return out

    def put_template(self, t: Template) -> None:
        """Store a new template."""
        chans = [{"station": ch.station, "sid": ch.sid, "offset_s": ch.offset_s} for ch in t.channels]
        with self._conn() as c:
            c.execute(
                f"INSERT INTO templates ({self._TPL}) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,"
                " %s)",
                (
                    t.id,
                    t.volcano,
                    t.name,
                    t.source,
                    t.family_id,
                    t.event_id,
                    t.active,
                    t.ref_time,
                    t.duration_s,
                    t.rate,
                    t.signature,
                    self._json(chans),
                    t.created_by,
                    t.created_at,
                    t.updated_at,
                ),
            )
            for ch in t.channels:
                c.execute(
                    "INSERT INTO template_samples (template_id, station, samples) VALUES (%s, %s, %s)",
                    (t.id, ch.station, pack(ch.samples)),
                )

    def template(self, template_id: str) -> Template | None:
        """One template."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {self._TPL} FROM templates WHERE id = %s AND deleted_at IS NULL", (template_id,)
            ).fetchall()
            out = self._templates_from(c, rows)
        return out[0] if out else None

    def templates(self, volcano: str | None) -> list[Template]:
        """Templates, newest first."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {self._TPL} FROM templates WHERE deleted_at IS NULL AND (%s::text IS NULL OR volcano = %s)"
                " ORDER BY created_at DESC",
                (volcano, volcano),
            ).fetchall()
            return self._templates_from(c, rows)

    def update_template(self, template_id: str, name: str | None, active: bool | None) -> Template:
        """Rename, activate or deactivate a template."""
        with self._conn() as c:
            c.execute(
                "UPDATE templates SET name = COALESCE(%s, name), active = COALESCE(%s, active), updated_at = now()"
                " WHERE id = %s",
                (name, active, template_id),
            )
        t = self.template(template_id)
        assert t is not None
        return t

    def delete_template(self, template_id: str) -> None:
        """Remove a template (its detections stay)."""
        with self._conn() as c:
            c.execute("UPDATE templates SET deleted_at = now(), active = false WHERE id = %s", (template_id,))

    _RUN = (
        "id, volcano, mode, templates, start_at, end_at, post, status, created_by, created_at, progress, cursor_at,"
        " stats, error, started_at, finished_at"
    )
    _RUN_COLS: ClassVar[dict[str, str]] = {
        "status": "status",
        "progress": "progress",
        "cursor": "cursor_at",
        "stats": "stats",
        "error": "error",
        "started_at": "started_at",
        "finished_at": "finished_at",
        "end": "end_at",
        "templates": "templates",
    }

    @staticmethod
    def _run(r: Any) -> Run:  # noqa: ANN401
        return Run(
            r[0],
            r[1],
            r[2],
            list(r[3]),
            r[4],
            r[5],
            bool(r[6]),
            r[7],
            r[8],
            r[9],
            float(r[10]),
            r[11],
            dict(r[12]),
            r[13],
            r[14],
            r[15],
        )

    def put_run(self, r: Run) -> None:
        """Store a new run."""
        with self._conn() as c:
            c.execute(
                f"INSERT INTO runs ({self._RUN}) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,"
                " %s)",
                (
                    r.id,
                    r.volcano,
                    r.mode,
                    self._json(r.templates),
                    r.start,
                    r.end,
                    r.post,
                    r.status,
                    r.created_by,
                    r.created_at,
                    r.progress,
                    r.cursor,
                    self._json(r.stats),
                    r.error,
                    r.started_at,
                    r.finished_at,
                ),
            )

    def run(self, run_id: str) -> Run | None:
        """One run."""
        with self._conn() as c:
            r = c.execute(f"SELECT {self._RUN} FROM runs WHERE id = %s", (run_id,)).fetchone()
        return self._run(r) if r else None

    def runs(self, volcano: str | None, limit: int = 100) -> list[Run]:
        """Runs, newest first."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {self._RUN} FROM runs WHERE (%s::text IS NULL OR volcano = %s) ORDER BY created_at DESC"
                " LIMIT %s",
                (volcano, volcano, limit),
            ).fetchall()
        return [self._run(r) for r in rows]

    def claim_run(self) -> Run | None:
        """The oldest queued batch run (or one whose runner stopped answering), now running here."""
        with self._conn() as c:
            r = c.execute(
                f"UPDATE runs SET status = 'running', started_at = COALESCE(started_at, now()), heartbeat = now()"
                f" WHERE id = (SELECT id FROM runs WHERE mode = 'batch' AND (status = 'queued' OR (status = 'running'"
                f" AND heartbeat < now() - interval '2 minutes')) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)"
                f" RETURNING {self._RUN}"
            ).fetchone()
        return self._run(r) if r else None

    def update_run(self, run_id: str, **changes: Any) -> Run:  # noqa: ANN401
        """Change a run's fields."""
        sets, args = ["heartbeat = now()"], []
        for k, v in changes.items():
            sets.append(f"{self._RUN_COLS[k]} = %s")
            args.append(self._json(v) if k in ("stats", "templates") else v)
        with self._conn() as c:
            r = c.execute(
                f"UPDATE runs SET {', '.join(sets)} WHERE id = %s RETURNING {self._RUN}", (*args, run_id)
            ).fetchone()
        return self._run(r)

    _DET = (
        "id, run_id, template_id, volcano, family_id, time, cc, threshold, mad, stations, station_cc,"
        " amplitude_ratio, event_id, outcome, created_at"
    )

    @staticmethod
    def _det(r: Any) -> Detection:  # noqa: ANN401
        return Detection(
            r[0],
            r[1],
            r[2],
            r[3],
            r[4],
            r[5],
            float(r[6]),
            float(r[7]),
            float(r[8]),
            int(r[9]),
            dict(r[10]),
            _f(r[11]),
            r[12],
            r[13],
            r[14],
        )

    def add_detection(self, d: Detection, tolerance_s: float) -> bool:
        """Store a detection unless the template already has one within tolerance_s."""
        from datetime import timedelta

        tol = timedelta(seconds=tolerance_s)
        with self._conn() as c:
            c.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", ("similarity-detect:" + d.template_id,))
            near = c.execute(
                "SELECT 1 FROM detections WHERE template_id = %s AND time > %s AND time < %s LIMIT 1",
                (d.template_id, d.time - tol, d.time + tol),
            ).fetchone()
            if near:
                return False
            c.execute(
                f"INSERT INTO detections ({self._DET}) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,"
                " %s)",
                (
                    d.id,
                    d.run_id,
                    d.template_id,
                    d.volcano,
                    d.family_id,
                    d.time,
                    d.cc,
                    d.threshold,
                    d.mad,
                    d.stations,
                    self._json(d.station_cc),
                    d.amplitude_ratio,
                    d.event_id,
                    d.outcome,
                    d.created_at,
                ),
            )
        return True

    def set_outcome(self, detection_id: str, event_id: str | None, outcome: str) -> None:
        """What became of a detection in the catalogue."""
        with self._conn() as c:
            c.execute(
                "UPDATE detections SET event_id = %s, outcome = %s WHERE id = %s", (event_id, outcome, detection_id)
            )

    def detections(
        self,
        volcano: str | None = None,
        run_id: str | None = None,
        template_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        limit: int = 5000,
    ) -> list[Detection]:
        """Detections matching every filter given, oldest first."""
        q = (
            f"SELECT {self._DET} FROM detections WHERE (%s::text IS NULL OR volcano = %s)"
            " AND (%s::text IS NULL OR run_id = %s) AND (%s::text IS NULL OR template_id = %s)"
            " AND (%s::timestamptz IS NULL OR time >= %s) AND (%s::timestamptz IS NULL OR time < %s)"
            " ORDER BY time LIMIT %s"
        )
        with self._conn() as c:
            rows = c.execute(
                q, (volcano, volcano, run_id, run_id, template_id, template_id, start, start, end, end, limit)
            ).fetchall()
        return [self._det(r) for r in rows]

    def put_trace(self, t: Trace) -> None:
        """Store a stretch of correlation."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO traces (run_id, template_id, start_at, step_s, threshold, samples) VALUES (%s, %s, %s,"
                " %s, %s, %s) ON CONFLICT (run_id, template_id, start_at) DO UPDATE SET samples = EXCLUDED.samples,"
                " threshold = EXCLUDED.threshold, step_s = EXCLUDED.step_s",
                (t.run_id, t.template_id, t.start, t.step_s, t.threshold, pack(t.values, "<f2")),
            )

    def traces(self, run_id: str, template_id: str, start: datetime, end: datetime) -> list[Trace]:
        """The stretches overlapping [start, end), in time order."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT start_at, step_s, threshold, samples FROM traces WHERE run_id = %s AND template_id = %s"
                " AND start_at < %s AND start_at > %s - interval '1 day' ORDER BY start_at",
                (run_id, template_id, end, start),
            ).fetchall()
        out = [Trace(run_id, template_id, r[0], float(r[1]), float(r[2]), unpack(r[3], "<f2")) for r in rows]
        return [t for t in out if t.start.timestamp() + len(t.values) * t.step_s > start.timestamp()]

    def open_alarm(self, key: str, volcano: str, family_id: str, peak: float, since: datetime) -> None:
        """Record an alarm's onset, or raise its peak while it lasts."""
        with self._conn() as c:
            c.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", ("similarity-alarm:" + key,))
            r = c.execute("SELECT id FROM alarm_history WHERE key = %s AND ended_at IS NULL", (key,)).fetchone()
            if r:
                c.execute("UPDATE alarm_history SET peak = GREATEST(peak, %s) WHERE id = %s", (peak, r[0]))
            else:
                c.execute(
                    "INSERT INTO alarm_history (key, volcano, family_id, peak, since) VALUES (%s, %s, %s, %s, %s)",
                    (key, volcano, family_id, peak, since),
                )

    def close_alarm(self, key: str, at: datetime) -> None:
        """Record an alarm's end."""
        with self._conn() as c:
            c.execute("UPDATE alarm_history SET ended_at = %s WHERE key = %s AND ended_at IS NULL", (at, key))

    def alarm_history(self, volcano: str | None, limit: int = 50) -> list[AlarmRecord]:
        """Onsets and ends, newest first."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT id, key, volcano, family_id, peak, since, ended_at FROM alarm_history"
                " WHERE (%s::text IS NULL OR volcano = %s) ORDER BY since DESC LIMIT %s",
                (volcano, volcano, limit),
            ).fetchall()
        return [AlarmRecord(int(r[0]), r[1], r[2], r[3], float(r[4]), r[5], r[6]) for r in rows]


def as_json(v: Any) -> str:  # noqa: ANN401
    """Compact JSON."""
    return json.dumps(v, separators=(",", ":"))
