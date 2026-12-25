"""Where the service keeps its data: settings documents, processed frames, ROI temperature samples, satellite
hotspots and their imports, InSAR dataset metadata (the rasters are in object storage) and alarm onsets.

MemoryStore serves tests and trials; PgStore is the service's own Postgres database.
"""

from __future__ import annotations

import secrets
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timezone
from typing import Any, Protocol

from .settings import Conflict, Entry


def new_id(prefix: str) -> str:
    """A short random id with a prefix."""
    return f"{prefix}-{secrets.token_hex(5)}"


def now_utc() -> datetime:
    """The current time in UTC."""
    return datetime.now(timezone.utc)


@dataclass(frozen=True)
class FrameRow:
    """One camera frame the service has looked at."""

    sid: str
    sha256: str
    at: datetime
    status: str  # ok, failed
    source: str = ""  # radiometric, palette
    t_min: float | None = None
    t_max: float | None = None
    error: str = ""


@dataclass(frozen=True)
class Sample:
    """One ROI's temperatures in one frame, with the rolling baseline it was judged against."""

    sid: str
    roi: str
    at: datetime
    frame_sha256: str
    max_c: float
    mean_c: float
    p95_c: float
    baseline_c: float | None = None
    spread_c: float | None = None
    z: float | None = None
    anomalous: bool = False

    def metric(self, name: str) -> float:
        """The value of max, p95 or mean."""
        return {"max": self.max_c, "p95": self.p95_c, "mean": self.mean_c}[name]


@dataclass(frozen=True)
class Hotspot:
    """One satellite active-fire pixel near a volcano."""

    id: str
    volcano: str
    source: str  # MODIS or VIIRS
    satellite: str
    acquired_at: datetime
    lat: float
    lon: float
    distance_km: float
    brightness_k: float | None
    frp_mw: float | None
    confidence: str
    daynight: str
    import_id: str


@dataclass(frozen=True)
class ImportRow:
    """One hotspot import: a file, or a pass of the online fetcher."""

    id: str
    origin: str  # file or fetch
    filename: str
    rows: int
    matched: int
    inserted: int
    duplicates: int
    rejected: int
    errors: list[str]
    created_by: str
    created_at: datetime


@dataclass(frozen=True)
class Dataset:
    """An imported InSAR product: one grid, one or more epochs."""

    id: str
    volcano: str
    title: str
    kind: str  # displacement, interferogram, velocity, coherence
    unit: str
    direction: str
    heading_deg: float | None
    incidence_deg: float | None
    west: float
    south: float
    east: float
    north: float
    width: int
    height: int
    grid_width: int
    grid_height: int
    notes: str
    filename: str
    created_by: str
    created_at: datetime


@dataclass(frozen=True)
class Epoch:
    """One raster of a dataset: a date (with the primary date of an interferogram)."""

    dataset_id: str
    idx: int
    primary_date: date | None
    date: date
    raster_key: str
    grid_key: str
    min: float | None
    max: float | None
    p02: float | None
    p98: float | None
    valid: float


@dataclass(frozen=True)
class AlarmRecord:
    """When an alarm began and ended."""

    id: int
    key: str
    volcano: str
    kind: str
    subject: str
    peak: float
    since: datetime
    ended_at: datetime | None


class Store(Protocol):
    """The service's data."""

    def ping(self) -> None:
        """Raise when the store is unreachable."""

    def settings_current(self, kind: str) -> dict[str, Entry]:
        """Every scope's latest document of a kind, removed scopes left out."""

    def settings_history(self, kind: str, scope: str) -> list[Entry]:
        """A scope's versions, newest first."""

    def settings_write(self, kind: str, scope: str, base: int, doc: dict[str, Any] | None, by: str, note: str) -> Entry:
        """Write the scope's next version on top of base (0: new); Conflict when base is not current."""

    def frame_seen(self, sid: str, sha256: str, at: datetime) -> bool:
        """Whether the frame was processed (or failed)."""

    def put_frame(self, f: FrameRow, samples: list[Sample]) -> None:
        """Record a processed frame with its ROI samples."""

    def last_frame_at(self, sid: str) -> datetime | None:
        """The time of the newest frame looked at."""

    def frames(self, sid: str, start: datetime, end: datetime, limit: int = 500) -> list[FrameRow]:
        """Frames looked at in [start, end), newest first."""

    def samples(self, sid: str, roi: str | None, start: datetime, end: datetime) -> list[Sample]:
        """ROI samples in [start, end), oldest first (roi None: every ROI)."""

    def latest_samples(self, sid: str) -> dict[str, Sample]:
        """Each ROI's newest sample."""

    def put_hotspots(self, rows: list[Hotspot]) -> int:
        """Insert the hotspots not already held; returns how many were new."""

    def hotspots(self, volcano: str, start: datetime, end: datetime) -> list[Hotspot]:
        """Hotspots acquired in [start, end), oldest first."""

    def put_import(self, row: ImportRow) -> None:
        """Record an import."""

    def imports(self, limit: int = 50) -> list[ImportRow]:
        """The latest imports, newest first."""

    def put_dataset(self, ds: Dataset, epochs: list[Epoch]) -> None:
        """Record an InSAR dataset and its epochs."""

    def datasets(self, volcano: str | None) -> list[Dataset]:
        """InSAR datasets, newest first."""

    def dataset(self, did: str) -> Dataset | None:
        """One dataset."""

    def epochs(self, did: str) -> list[Epoch]:
        """A dataset's epochs in order."""

    def delete_dataset(self, did: str) -> bool:
        """Remove a dataset and its epochs."""

    def open_alarm(self, key: str, volcano: str, kind: str, subject: str, value: float, at: datetime) -> None:
        """Record an onset (or raise the peak of the open record)."""

    def close_alarm(self, key: str, at: datetime) -> None:
        """Record an end."""

    def alarm_history(self, volcano: str | None, limit: int = 200) -> list[AlarmRecord]:
        """Onsets and ends, newest first."""


@dataclass
class MemoryStore:
    """Everything in memory."""

    _settings: list[Entry] = field(default_factory=list)
    _frames: dict[tuple[str, datetime, str], FrameRow] = field(default_factory=dict)
    _samples: dict[tuple[str, str, datetime], Sample] = field(default_factory=dict)
    _hotspots: dict[str, Hotspot] = field(default_factory=dict)
    _imports: list[ImportRow] = field(default_factory=list)
    _datasets: dict[str, Dataset] = field(default_factory=dict)
    _epochs: dict[str, list[Epoch]] = field(default_factory=dict)
    _alarms: list[AlarmRecord] = field(default_factory=list)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def ping(self) -> None:
        """Always reachable."""

    def settings_current(self, kind: str) -> dict[str, Entry]:
        """Every scope's latest document of a kind."""
        with self._lock:
            latest: dict[str, Entry] = {}
            for e in self._settings:
                if e.kind == kind:
                    latest[e.scope] = e
            return {k: replace(v, doc=deepcopy(v.doc)) for k, v in latest.items() if v.doc is not None}

    def settings_history(self, kind: str, scope: str) -> list[Entry]:
        """A scope's versions, newest first."""
        with self._lock:
            return [
                replace(e, doc=deepcopy(e.doc)) for e in reversed(self._settings) if (e.kind, e.scope) == (kind, scope)
            ]

    def settings_write(self, kind: str, scope: str, base: int, doc: dict[str, Any] | None, by: str, note: str) -> Entry:
        """Write the scope's next version on top of base."""
        with self._lock:
            cur = max((e.version for e in self._settings if (e.kind, e.scope) == (kind, scope)), default=0)
            if cur != base:
                raise Conflict(f"{scope} is at version {cur}, not {base}")
            e = Entry(kind, scope, base + 1, deepcopy(doc), by, now_utc(), note)
            self._settings.append(e)
            return e

    def frame_seen(self, sid: str, sha256: str, at: datetime) -> bool:
        """Whether the frame was looked at."""
        with self._lock:
            return (sid, at, sha256) in self._frames

    def put_frame(self, f: FrameRow, samples: list[Sample]) -> None:
        """Record a frame and its samples."""
        with self._lock:
            self._frames[(f.sid, f.at, f.sha256)] = f
            for s in samples:
                self._samples[(s.sid, s.roi, s.at)] = s

    def last_frame_at(self, sid: str) -> datetime | None:
        """The newest frame's time."""
        with self._lock:
            return max((f.at for (s, _, _), f in self._frames.items() if s == sid), default=None)

    def frames(self, sid: str, start: datetime, end: datetime, limit: int = 500) -> list[FrameRow]:
        """Frames in [start, end), newest first."""
        with self._lock:
            rows = [f for (s, _, _), f in self._frames.items() if s == sid and start <= f.at < end]
        return sorted(rows, key=lambda f: f.at, reverse=True)[:limit]

    def samples(self, sid: str, roi: str | None, start: datetime, end: datetime) -> list[Sample]:
        """Samples in [start, end), oldest first."""
        with self._lock:
            rows = [
                s
                for (x, r, t), s in self._samples.items()
                if x == sid and (roi is None or r == roi) and start <= t < end
            ]
        return sorted(rows, key=lambda s: (s.at, s.roi))

    def latest_samples(self, sid: str) -> dict[str, Sample]:
        """Each ROI's newest sample."""
        out: dict[str, Sample] = {}
        with self._lock:
            for (x, r, _), s in self._samples.items():
                if x == sid and (r not in out or s.at > out[r].at):
                    out[r] = s
        return out

    def put_hotspots(self, rows: list[Hotspot]) -> int:
        """Insert the new ones."""
        n = 0
        with self._lock:
            for h in rows:
                if h.id not in self._hotspots:
                    self._hotspots[h.id] = h
                    n += 1
        return n

    def hotspots(self, volcano: str, start: datetime, end: datetime) -> list[Hotspot]:
        """Hotspots in [start, end), oldest first."""
        with self._lock:
            rows = [h for h in self._hotspots.values() if h.volcano == volcano and start <= h.acquired_at < end]
        return sorted(rows, key=lambda h: (h.acquired_at, h.id))

    def put_import(self, row: ImportRow) -> None:
        """Record an import."""
        with self._lock:
            self._imports.append(row)

    def imports(self, limit: int = 50) -> list[ImportRow]:
        """Newest first."""
        with self._lock:
            return list(reversed(self._imports))[:limit]

    def put_dataset(self, ds: Dataset, epochs: list[Epoch]) -> None:
        """Record a dataset."""
        with self._lock:
            self._datasets[ds.id] = ds
            self._epochs[ds.id] = sorted(epochs, key=lambda e: e.idx)

    def datasets(self, volcano: str | None) -> list[Dataset]:
        """Newest first."""
        with self._lock:
            rows = [d for d in self._datasets.values() if volcano is None or d.volcano == volcano]
        return sorted(rows, key=lambda d: d.created_at, reverse=True)

    def dataset(self, did: str) -> Dataset | None:
        """One dataset."""
        with self._lock:
            return self._datasets.get(did)

    def epochs(self, did: str) -> list[Epoch]:
        """In order."""
        with self._lock:
            return list(self._epochs.get(did, []))

    def delete_dataset(self, did: str) -> bool:
        """Remove it."""
        with self._lock:
            self._epochs.pop(did, None)
            return self._datasets.pop(did, None) is not None

    def open_alarm(self, key: str, volcano: str, kind: str, subject: str, value: float, at: datetime) -> None:
        """Record an onset or raise the peak."""
        with self._lock:
            for i, a in enumerate(self._alarms):
                if a.key == key and a.ended_at is None:
                    if value > a.peak:
                        self._alarms[i] = replace(a, peak=value)
                    return
            self._alarms.append(AlarmRecord(len(self._alarms) + 1, key, volcano, kind, subject, value, at, None))

    def close_alarm(self, key: str, at: datetime) -> None:
        """Record an end."""
        with self._lock:
            for i, a in enumerate(self._alarms):
                if a.key == key and a.ended_at is None:
                    self._alarms[i] = replace(a, ended_at=at)

    def alarm_history(self, volcano: str | None, limit: int = 200) -> list[AlarmRecord]:
        """Newest first."""
        with self._lock:
            rows = [a for a in self._alarms if volcano is None or a.volcano == volcano]
        return sorted(rows, key=lambda a: (a.since, a.id), reverse=True)[:limit]


_SAMPLE_COLS = "sid, roi, at, frame_sha256, max_c, mean_c, p95_c, baseline_c, spread_c, z, anomalous"
_HOTSPOT_COLS = (
    "id, volcano, source, satellite, acquired_at, lat, lon, distance_km, brightness_k, frp_mw, confidence, daynight,"
    " import_id"
)
_DATASET_COLS = (
    "id, volcano, title, kind, unit, direction, heading_deg, incidence_deg, west, south, east, north, width, height,"
    " grid_width, grid_height, notes, filename, created_by, created_at"
)
_EPOCH_COLS = "dataset_id, idx, primary_date, date, raster_key, grid_key, min, max, p02, p98, valid"


def _f(v: Any) -> float | None:  # noqa: ANN401
    return None if v is None else float(v)


class PgStore:
    """The service's Postgres."""

    def __init__(self, url: str) -> None:
        import psycopg

        self._psycopg = psycopg
        self.url = url

    @contextmanager
    def _conn(self) -> Iterator[Any]:
        with self._psycopg.connect(self.url, connect_timeout=5, autocommit=True) as conn, conn.transaction():
            yield conn

    def ping(self) -> None:
        """Raise when unreachable."""
        with self._conn() as c:
            c.execute("SELECT 1")

    @staticmethod
    def _entry(r: Any) -> Entry:  # noqa: ANN401
        return Entry(r[0], r[1], r[2], r[3], r[4], r[5], r[6])

    def settings_current(self, kind: str) -> dict[str, Entry]:
        """Every scope's latest document of a kind."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT DISTINCT ON (scope) kind, scope, version, doc, updated_by, updated_at, note FROM settings"
                " WHERE kind = %s ORDER BY scope, version DESC",
                (kind,),
            ).fetchall()
        return {r[1]: self._entry(r) for r in rows if r[3] is not None}

    def settings_history(self, kind: str, scope: str) -> list[Entry]:
        """Newest first."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT kind, scope, version, doc, updated_by, updated_at, note FROM settings"
                " WHERE kind = %s AND scope = %s ORDER BY version DESC LIMIT 200",
                (kind, scope),
            ).fetchall()
        return [self._entry(r) for r in rows]

    def settings_write(self, kind: str, scope: str, base: int, doc: dict[str, Any] | None, by: str, note: str) -> Entry:
        """Write the next version on top of base."""
        from psycopg.types.json import Jsonb

        with self._conn() as c:
            c.execute("SELECT pg_advisory_xact_lock(%s)", (0x7E4A5E77,))
            row = c.execute(
                "SELECT COALESCE(MAX(version), 0) FROM settings WHERE kind = %s AND scope = %s", (kind, scope)
            ).fetchone()
            cur = int(row[0]) if row else 0
            if cur != base:
                raise Conflict(f"{scope} is at version {cur}, not {base}")
            r = c.execute(
                "INSERT INTO settings (kind, scope, version, doc, updated_by, note) VALUES (%s, %s, %s, %s, %s, %s)"
                " RETURNING kind, scope, version, doc, updated_by, updated_at, note",
                (kind, scope, base + 1, Jsonb(doc) if doc is not None else None, by, note),
            ).fetchone()
        return self._entry(r)

    def frame_seen(self, sid: str, sha256: str, at: datetime) -> bool:
        """Whether looked at."""
        with self._conn() as c:
            row = c.execute("SELECT 1 FROM frames WHERE sid = %s AND at = %s AND sha256 = %s", (sid, at, sha256))
            return row.fetchone() is not None

    def put_frame(self, f: FrameRow, samples: list[Sample]) -> None:
        """Record a frame and its samples in one transaction."""
        with self._conn() as c:
            c.execute(
                "INSERT INTO frames (sid, sha256, at, status, source, t_min, t_max, error)"
                " VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (sid, at, sha256) DO NOTHING",
                (f.sid, f.sha256, f.at, f.status, f.source, f.t_min, f.t_max, f.error),
            )
            for s in samples:
                c.execute(
                    f"INSERT INTO roi_samples ({_SAMPLE_COLS}) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
                    " ON CONFLICT (sid, roi, at) DO NOTHING",
                    (
                        s.sid,
                        s.roi,
                        s.at,
                        s.frame_sha256,
                        s.max_c,
                        s.mean_c,
                        s.p95_c,
                        s.baseline_c,
                        s.spread_c,
                        s.z,
                        s.anomalous,
                    ),
                )

    def last_frame_at(self, sid: str) -> datetime | None:
        """The newest frame's time."""
        with self._conn() as c:
            row = c.execute("SELECT MAX(at) FROM frames WHERE sid = %s", (sid,)).fetchone()
        return row[0] if row and row[0] else None

    def frames(self, sid: str, start: datetime, end: datetime, limit: int = 500) -> list[FrameRow]:
        """Newest first."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT sid, sha256, at, status, source, t_min, t_max, error FROM frames"
                " WHERE sid = %s AND at >= %s AND at < %s ORDER BY at DESC LIMIT %s",
                (sid, start, end, limit),
            ).fetchall()
        return [FrameRow(r[0], r[1], r[2], r[3], r[4], _f(r[5]), _f(r[6]), r[7]) for r in rows]

    @staticmethod
    def _sample(r: Any) -> Sample:  # noqa: ANN401
        return Sample(
            r[0], r[1], r[2], r[3], float(r[4]), float(r[5]), float(r[6]), _f(r[7]), _f(r[8]), _f(r[9]), bool(r[10])
        )

    def samples(self, sid: str, roi: str | None, start: datetime, end: datetime) -> list[Sample]:
        """Oldest first."""
        q = f"SELECT {_SAMPLE_COLS} FROM roi_samples WHERE sid = %s AND at >= %s AND at < %s"
        args: list[Any] = [sid, start, end]
        if roi is not None:
            q += " AND roi = %s"
            args.append(roi)
        with self._conn() as c:
            rows = c.execute(q + " ORDER BY at, roi", args).fetchall()
        return [self._sample(r) for r in rows]

    def latest_samples(self, sid: str) -> dict[str, Sample]:
        """Each ROI's newest."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT DISTINCT ON (roi) {_SAMPLE_COLS} FROM roi_samples WHERE sid = %s ORDER BY roi, at DESC", (sid,)
            ).fetchall()
        return {r[1]: self._sample(r) for r in rows}

    def put_hotspots(self, rows: list[Hotspot]) -> int:
        """Insert the new ones."""
        n = 0
        with self._conn() as c:
            for h in rows:
                cur = c.execute(
                    f"INSERT INTO hotspots ({_HOTSPOT_COLS}) VALUES ({', '.join(['%s'] * 13)})"
                    " ON CONFLICT (id) DO NOTHING",
                    (
                        h.id,
                        h.volcano,
                        h.source,
                        h.satellite,
                        h.acquired_at,
                        h.lat,
                        h.lon,
                        h.distance_km,
                        h.brightness_k,
                        h.frp_mw,
                        h.confidence,
                        h.daynight,
                        h.import_id,
                    ),
                )
                n += cur.rowcount
        return n

    def hotspots(self, volcano: str, start: datetime, end: datetime) -> list[Hotspot]:
        """Oldest first."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {_HOTSPOT_COLS} FROM hotspots WHERE volcano = %s AND acquired_at >= %s AND acquired_at < %s"
                " ORDER BY acquired_at, id",
                (volcano, start, end),
            ).fetchall()
        return [
            Hotspot(r[0], r[1], r[2], r[3], r[4], r[5], r[6], float(r[7]), _f(r[8]), _f(r[9]), r[10], r[11], r[12])
            for r in rows
        ]

    def put_import(self, row: ImportRow) -> None:
        """Record an import."""
        from psycopg.types.json import Jsonb

        with self._conn() as c:
            c.execute(
                "INSERT INTO hotspot_imports (id, origin, filename, rows, matched, inserted, duplicates, rejected,"
                " errors, created_by, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (
                    row.id,
                    row.origin,
                    row.filename,
                    row.rows,
                    row.matched,
                    row.inserted,
                    row.duplicates,
                    row.rejected,
                    Jsonb(row.errors),
                    row.created_by,
                    row.created_at,
                ),
            )

    def imports(self, limit: int = 50) -> list[ImportRow]:
        """Newest first."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT id, origin, filename, rows, matched, inserted, duplicates, rejected, errors, created_by,"
                " created_at FROM hotspot_imports ORDER BY created_at DESC LIMIT %s",
                (limit,),
            ).fetchall()
        return [ImportRow(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], list(r[8] or []), r[9], r[10]) for r in rows]

    def put_dataset(self, ds: Dataset, epochs: list[Epoch]) -> None:
        """Record a dataset and its epochs."""
        with self._conn() as c:
            c.execute(
                f"INSERT INTO insar_datasets ({_DATASET_COLS}) VALUES ({', '.join(['%s'] * 20)})",
                (
                    ds.id,
                    ds.volcano,
                    ds.title,
                    ds.kind,
                    ds.unit,
                    ds.direction,
                    ds.heading_deg,
                    ds.incidence_deg,
                    ds.west,
                    ds.south,
                    ds.east,
                    ds.north,
                    ds.width,
                    ds.height,
                    ds.grid_width,
                    ds.grid_height,
                    ds.notes,
                    ds.filename,
                    ds.created_by,
                    ds.created_at,
                ),
            )
            for e in epochs:
                c.execute(
                    f"INSERT INTO insar_epochs ({_EPOCH_COLS}) VALUES ({', '.join(['%s'] * 11)})",
                    (
                        e.dataset_id,
                        e.idx,
                        e.primary_date,
                        e.date,
                        e.raster_key,
                        e.grid_key,
                        e.min,
                        e.max,
                        e.p02,
                        e.p98,
                        e.valid,
                    ),
                )

    @staticmethod
    def _dataset(r: Any) -> Dataset:  # noqa: ANN401
        return Dataset(
            r[0],
            r[1],
            r[2],
            r[3],
            r[4],
            r[5],
            _f(r[6]),
            _f(r[7]),
            float(r[8]),
            float(r[9]),
            float(r[10]),
            float(r[11]),
            int(r[12]),
            int(r[13]),
            int(r[14]),
            int(r[15]),
            r[16],
            r[17],
            r[18],
            r[19],
        )

    def datasets(self, volcano: str | None) -> list[Dataset]:
        """Newest first."""
        q = f"SELECT {_DATASET_COLS} FROM insar_datasets"
        args: list[Any] = []
        if volcano is not None:
            q += " WHERE volcano = %s"
            args.append(volcano)
        with self._conn() as c:
            rows = c.execute(q + " ORDER BY created_at DESC", args).fetchall()
        return [self._dataset(r) for r in rows]

    def dataset(self, did: str) -> Dataset | None:
        """One dataset."""
        with self._conn() as c:
            r = c.execute(f"SELECT {_DATASET_COLS} FROM insar_datasets WHERE id = %s", (did,)).fetchone()
        return self._dataset(r) if r else None

    def epochs(self, did: str) -> list[Epoch]:
        """In order."""
        with self._conn() as c:
            rows = c.execute(
                f"SELECT {_EPOCH_COLS} FROM insar_epochs WHERE dataset_id = %s ORDER BY idx", (did,)
            ).fetchall()
        return [
            Epoch(r[0], int(r[1]), r[2], r[3], r[4], r[5], _f(r[6]), _f(r[7]), _f(r[8]), _f(r[9]), float(r[10]))
            for r in rows
        ]

    def delete_dataset(self, did: str) -> bool:
        """Remove it."""
        with self._conn() as c:
            cur = c.execute("DELETE FROM insar_datasets WHERE id = %s", (did,))
            return bool(cur.rowcount)

    def open_alarm(self, key: str, volcano: str, kind: str, subject: str, value: float, at: datetime) -> None:
        """Record an onset or raise the peak."""
        with self._conn() as c:
            cur = c.execute(
                "UPDATE alarm_history SET peak = GREATEST(peak, %s) WHERE key = %s AND ended_at IS NULL", (value, key)
            )
            if not cur.rowcount:
                c.execute(
                    "INSERT INTO alarm_history (key, volcano, kind, subject, peak, since)"
                    " VALUES (%s, %s, %s, %s, %s, %s)"
                    " ON CONFLICT DO NOTHING",
                    (key, volcano, kind, subject, value, at),
                )

    def close_alarm(self, key: str, at: datetime) -> None:
        """Record an end."""
        with self._conn() as c:
            c.execute("UPDATE alarm_history SET ended_at = %s WHERE key = %s AND ended_at IS NULL", (at, key))

    def alarm_history(self, volcano: str | None, limit: int = 200) -> list[AlarmRecord]:
        """Newest first."""
        q = "SELECT id, key, volcano, kind, subject, peak, since, ended_at FROM alarm_history"
        args: list[Any] = []
        if volcano is not None:
            q += " WHERE volcano = %s"
            args.append(volcano)
        with self._conn() as c:
            rows = c.execute(q + " ORDER BY since DESC, id DESC LIMIT %s", [*args, limit]).fetchall()
        return [AlarmRecord(int(r[0]), r[1], r[2], r[3], r[4], float(r[5]), r[6], r[7]) for r in rows]
