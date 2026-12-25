"""Runs and their waveform fits: Postgres, or memory for tests and trials."""

from __future__ import annotations

import secrets
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol

STALE = timedelta(minutes=15)  # a running run not touched for this long has lost its worker


def new_id() -> str:
    """A run id."""
    return "mtr_" + secrets.token_hex(8)


def _now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass
class Fit:
    """Observed against synthetic on one station's component, decimated for display."""

    sid: str
    component: str
    start: datetime
    sample_rate: float
    observed: list[float]
    synthetic: list[float]
    variance_reduction: float
    time_shift_s: float


@dataclass
class Run:
    """One inversion of one event."""

    id: str
    event_id: str
    catalogue: str
    volcano: str
    created_by: str
    created_at: datetime
    options: dict[str, Any] = field(default_factory=dict)
    automatic: bool = False
    origin_id: str = ""
    status: str = "queued"
    error: str = ""
    updated_at: datetime | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    moment_tensor_id: str = ""
    result: dict[str, Any] | None = None
    benchmark: dict[str, Any] | None = None


class Store(Protocol):
    """What the service keeps."""

    def ping(self) -> None: ...  # noqa: D102
    def put_run(self, r: Run) -> None: ...  # noqa: D102
    def run(self, run_id: str) -> Run | None: ...  # noqa: D102
    def runs(self, event_id: str | None = None, limit: int = 100) -> list[Run]: ...  # noqa: D102
    def has_run(self, event_id: str, origin_id: str) -> bool: ...  # noqa: D102
    def claim_run(self) -> Run | None: ...  # noqa: D102
    def touch(self, run_id: str) -> None: ...  # noqa: D102
    def finish(self, run_id: str, fits: list[Fit], **changes: Any) -> Run: ...  # noqa: D102, ANN401
    def fits(self, run_id: str) -> list[Fit]: ...  # noqa: D102


class MemoryStore:
    """Everything in memory."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._runs: dict[str, Run] = {}
        self._fits: dict[str, list[Fit]] = {}

    def ping(self) -> None:
        """Always answers."""

    def put_run(self, r: Run) -> None:
        """Store a run."""
        with self._lock:
            r.updated_at = r.updated_at or r.created_at
            self._runs[r.id] = deepcopy(r)

    def run(self, run_id: str) -> Run | None:
        """One run."""
        with self._lock:
            r = self._runs.get(run_id)
            return deepcopy(r) if r else None

    def runs(self, event_id: str | None = None, limit: int = 100) -> list[Run]:
        """Runs, newest first."""
        with self._lock:
            rs = [r for r in self._runs.values() if event_id is None or r.event_id == event_id]
            return [deepcopy(r) for r in sorted(rs, key=lambda r: r.created_at, reverse=True)[:limit]]

    def has_run(self, event_id: str, origin_id: str) -> bool:
        """Whether the origin has a run that is queued, running or done."""
        with self._lock:
            return any(
                r.event_id == event_id and r.origin_id == origin_id and r.status != "failed"
                for r in self._runs.values()
            )

    def claim_run(self) -> Run | None:
        """The oldest queued run (or one whose worker went away), now running."""
        with self._lock:
            now = _now()
            ready = [
                r
                for r in self._runs.values()
                if r.status == "queued" or (r.status == "running" and (r.updated_at or now) < now - STALE)
            ]
            if not ready:
                return None
            r = min(ready, key=lambda r: r.created_at)
            r.status, r.started_at, r.updated_at = "running", r.started_at or now, now
            return deepcopy(r)

    def touch(self, run_id: str) -> None:
        """The run is still being worked on."""
        with self._lock:
            self._runs[run_id].updated_at = _now()

    def finish(self, run_id: str, fits: list[Fit], **changes: Any) -> Run:  # noqa: ANN401
        """Record the outcome (status, error, moment_tensor_id, result, benchmark, origin_id) and the fits."""
        with self._lock:
            r = self._runs[run_id]
            for k, v in changes.items():
                setattr(r, k, v)
            r.updated_at = r.finished_at = _now()
            self._fits[run_id] = deepcopy(fits)
            return deepcopy(r)

    def fits(self, run_id: str) -> list[Fit]:
        """A run's fits."""
        with self._lock:
            return deepcopy(self._fits.get(run_id, []))


_RUN = (
    "id, event_id, catalogue, volcano, created_by, created_at, options, automatic, origin_id, status, error, "
    "updated_at, started_at, finished_at, moment_tensor_id, result, benchmark"
)
_FINISH = {"status", "error", "moment_tensor_id", "result", "benchmark", "origin_id"}


class PgStore:
    """Runs and fits in the service's Postgres (psycopg 3, a small pool of connections)."""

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

    @staticmethod
    def _json(v: Any) -> Any:  # noqa: ANN401
        from psycopg.types.json import Jsonb

        return None if v is None else Jsonb(v)

    @staticmethod
    def _run(row: Any) -> Run:  # noqa: ANN401
        return Run(
            id=row[0],
            event_id=row[1],
            catalogue=row[2],
            volcano=row[3],
            created_by=row[4],
            created_at=row[5],
            options=row[6] or {},
            automatic=row[7],
            origin_id=row[8],
            status=row[9],
            error=row[10],
            updated_at=row[11],
            started_at=row[12],
            finished_at=row[13],
            moment_tensor_id=row[14],
            result=row[15],
            benchmark=row[16],
        )

    def ping(self) -> None:
        """Raise when Postgres does not answer."""
        with self._conn() as c:
            c.execute("SELECT 1")

    def put_run(self, r: Run) -> None:
        """Store a new run."""
        with self._conn() as c:
            c.execute(
                f"INSERT INTO runs ({_RUN}) VALUES ({', '.join(['%s'] * 17)})",
                (
                    r.id,
                    r.event_id,
                    r.catalogue,
                    r.volcano,
                    r.created_by,
                    r.created_at,
                    self._json(r.options),
                    r.automatic,
                    r.origin_id,
                    r.status,
                    r.error,
                    r.updated_at or r.created_at,
                    r.started_at,
                    r.finished_at,
                    r.moment_tensor_id,
                    self._json(r.result),
                    self._json(r.benchmark),
                ),
            )

    def run(self, run_id: str) -> Run | None:
        """One run."""
        with self._conn() as c:
            row = c.execute(f"SELECT {_RUN} FROM runs WHERE id = %s", (run_id,)).fetchone()
        return self._run(row) if row else None

    def runs(self, event_id: str | None = None, limit: int = 100) -> list[Run]:
        """Runs, newest first."""
        with self._conn() as c:
            if event_id is None:
                rows = c.execute(f"SELECT {_RUN} FROM runs ORDER BY created_at DESC LIMIT %s", (limit,)).fetchall()
            else:
                rows = c.execute(
                    f"SELECT {_RUN} FROM runs WHERE event_id = %s ORDER BY created_at DESC LIMIT %s", (event_id, limit)
                ).fetchall()
        return [self._run(r) for r in rows]

    def has_run(self, event_id: str, origin_id: str) -> bool:
        """Whether the origin has a run that is queued, running or done."""
        with self._conn() as c:
            row = c.execute(
                "SELECT 1 FROM runs WHERE event_id = %s AND origin_id = %s AND status <> 'failed' LIMIT 1",
                (event_id, origin_id),
            ).fetchone()
        return row is not None

    def claim_run(self) -> Run | None:
        """The oldest queued run (or one whose worker went away), now running here."""
        with self._conn() as c:
            row = c.execute(
                f"UPDATE runs SET status = 'running', started_at = COALESCE(started_at, now()), updated_at = now()"
                f" WHERE id = (SELECT id FROM runs WHERE status = 'queued' OR (status = 'running'"
                f" AND updated_at < now() - %s) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)"
                f" RETURNING {_RUN}",
                (STALE,),
            ).fetchone()
        return self._run(row) if row else None

    def touch(self, run_id: str) -> None:
        """The run is still being worked on."""
        with self._conn() as c:
            c.execute("UPDATE runs SET updated_at = now() WHERE id = %s", (run_id,))

    def finish(self, run_id: str, fits: list[Fit], **changes: Any) -> Run:  # noqa: ANN401
        """Record the outcome and the fits in one transaction."""
        bad = set(changes) - _FINISH
        if bad:
            raise ValueError(f"cannot change {sorted(bad)}")
        sets, args = ["updated_at = now()", "finished_at = now()"], []
        for k, v in changes.items():
            sets.append(f"{k} = %s")
            args.append(self._json(v) if k in ("result", "benchmark") else v)
        with self._conn() as c:
            row = c.execute(
                f"UPDATE runs SET {', '.join(sets)} WHERE id = %s RETURNING {_RUN}", (*args, run_id)
            ).fetchone()
            c.execute("DELETE FROM fits WHERE run_id = %s", (run_id,))
            for f in fits:
                c.execute(
                    "INSERT INTO fits (run_id, sid, component, start, sample_rate, observed, synthetic,"
                    " variance_reduction, time_shift_s) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                    (
                        run_id,
                        f.sid,
                        f.component,
                        f.start,
                        f.sample_rate,
                        self._json(f.observed),
                        self._json(f.synthetic),
                        f.variance_reduction,
                        f.time_shift_s,
                    ),
                )
        return self._run(row)

    def fits(self, run_id: str) -> list[Fit]:
        """A run's fits, by station and component."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT sid, component, start, sample_rate, observed, synthetic, variance_reduction, time_shift_s"
                " FROM fits WHERE run_id = %s ORDER BY sid, component",
                (run_id,),
            ).fetchall()
        return [Fit(r[0], r[1], r[2], r[3], list(r[4]), list(r[5]), r[6], r[7]) for r in rows]
