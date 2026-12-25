"""Where results live: failure-forecast fits, the daily correlation functions (compressed) and the dv/v series, in
the service's own Postgres database, or in memory for tests and trials."""

from __future__ import annotations

import json
import secrets
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from typing import Any


def new_id(prefix: str) -> str:
    """A short random id."""
    alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
    return prefix + "-" + "".join(secrets.choice(alphabet) for _ in range(10))


@dataclass
class FitRow:
    """A stored failure forecast."""

    id: str
    volcano: str
    label: str
    input: dict[str, Any]
    params: dict[str, Any]
    result: dict[str, Any]
    note: str
    created_by: str
    created_at: datetime


@dataclass
class CcfDay:
    """One day's correlation of a pair."""

    day: date
    windows: int
    data: bytes


@dataclass
class DvvRow:
    """One day of a pair's dv/v (percent) and coherence."""

    pair: str
    day: date
    dvv: float
    cc: float
    err: float


@dataclass
class Recompute:
    """A request to make a volcano's correlations again from a day."""

    volcano: str
    from_day: date
    requested_by: str
    requested_at: datetime


class Store:
    """The storage interface."""

    def ping(self) -> None:
        """Raise when storage is unreachable."""

    def add_fit(self, f: FitRow) -> None:
        """Store a fit."""
        raise NotImplementedError

    def fits(self, volcano: str | None, limit: int = 100) -> list[FitRow]:
        """Fits, newest first."""
        raise NotImplementedError

    def fit(self, fit_id: str) -> FitRow | None:
        """One fit."""
        raise NotImplementedError

    def delete_fit(self, fit_id: str) -> bool:
        """Remove a fit; whether it existed."""
        raise NotImplementedError

    def put_ccf(self, volcano: str, pair: str, day: date, signature: str, c: CcfDay) -> None:
        """Store (or replace) one day's correlation."""
        raise NotImplementedError

    def ccf_days(self, volcano: str, pair: str, signature: str) -> set[date]:
        """The days stored for the pair."""
        raise NotImplementedError

    def ccfs(self, volcano: str, pair: str, signature: str, start: date, end: date) -> list[CcfDay]:
        """The pair's days in [start, end], oldest first."""
        raise NotImplementedError

    def delete_ccfs(self, volcano: str, from_day: date) -> int:
        """Forget a volcano's correlations from a day on."""
        raise NotImplementedError

    def replace_dvv(self, volcano: str, pair: str, rows: list[DvvRow]) -> None:
        """Replace a pair's whole dv/v series."""
        raise NotImplementedError

    def dvv(self, volcano: str, pair: str | None, start: date, end: date) -> list[DvvRow]:
        """dv/v rows in [start, end], by pair then day."""
        raise NotImplementedError

    def request_recompute(self, r: Recompute) -> None:
        """Ask for a volcano's correlations to be made again (the earliest day asked wins)."""
        raise NotImplementedError

    def recompute(self, volcano: str) -> Recompute | None:
        """The pending request."""
        raise NotImplementedError

    def done_recompute(self, volcano: str, at: datetime) -> None:
        """Drop a request made before at."""
        raise NotImplementedError


@dataclass
class MemoryStore(Store):
    """Everything in memory."""

    _fits: dict[str, FitRow] = field(default_factory=dict)
    _ccf: dict[tuple[str, str, str, date], CcfDay] = field(default_factory=dict)
    _dvv: dict[tuple[str, str], list[DvvRow]] = field(default_factory=dict)
    _recompute: dict[str, Recompute] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def add_fit(self, f: FitRow) -> None:
        """Store a fit."""
        with self._lock:
            self._fits[f.id] = replace(f)

    def fits(self, volcano: str | None, limit: int = 100) -> list[FitRow]:
        """Fits, newest first."""
        with self._lock:
            out = [f for f in self._fits.values() if volcano is None or f.volcano == volcano]
        return sorted(out, key=lambda f: f.created_at, reverse=True)[:limit]

    def fit(self, fit_id: str) -> FitRow | None:
        """One fit."""
        with self._lock:
            return self._fits.get(fit_id)

    def delete_fit(self, fit_id: str) -> bool:
        """Remove a fit."""
        with self._lock:
            return self._fits.pop(fit_id, None) is not None

    def put_ccf(self, volcano: str, pair: str, day: date, signature: str, c: CcfDay) -> None:
        """Store one day's correlation."""
        with self._lock:
            self._ccf[(volcano, pair, signature, day)] = c

    def ccf_days(self, volcano: str, pair: str, signature: str) -> set[date]:
        """The days stored for the pair."""
        with self._lock:
            return {k[3] for k in self._ccf if k[:3] == (volcano, pair, signature)}

    def ccfs(self, volcano: str, pair: str, signature: str, start: date, end: date) -> list[CcfDay]:
        """The pair's days in [start, end]."""
        with self._lock:
            out = [c for k, c in self._ccf.items() if k[:3] == (volcano, pair, signature) and start <= k[3] <= end]
        return sorted(out, key=lambda c: c.day)

    def delete_ccfs(self, volcano: str, from_day: date) -> int:
        """Forget a volcano's correlations from a day on."""
        with self._lock:
            gone = [k for k in self._ccf if k[0] == volcano and k[3] >= from_day]
            for k in gone:
                del self._ccf[k]
        return len(gone)

    def replace_dvv(self, volcano: str, pair: str, rows: list[DvvRow]) -> None:
        """Replace a pair's dv/v series."""
        with self._lock:
            self._dvv[(volcano, pair)] = list(rows)

    def dvv(self, volcano: str, pair: str | None, start: date, end: date) -> list[DvvRow]:
        """dv/v rows in [start, end]."""
        with self._lock:
            out = [
                r
                for (v, p), rows in self._dvv.items()
                if v == volcano and (pair is None or p == pair)
                for r in rows
                if start <= r.day <= end
            ]
        return sorted(out, key=lambda r: (r.pair, r.day))

    def request_recompute(self, r: Recompute) -> None:
        """Ask for a recompute."""
        with self._lock:
            cur = self._recompute.get(r.volcano)
            if cur is None or r.from_day < cur.from_day:
                self._recompute[r.volcano] = r
            else:
                self._recompute[r.volcano] = replace(cur, requested_at=r.requested_at)

    def recompute(self, volcano: str) -> Recompute | None:
        """The pending request."""
        with self._lock:
            return self._recompute.get(volcano)

    def done_recompute(self, volcano: str, at: datetime) -> None:
        """Drop a request made before at."""
        with self._lock:
            cur = self._recompute.get(volcano)
            if cur is not None and cur.requested_at <= at:
                del self._recompute[volcano]


class PgStore(Store):
    """Postgres (psycopg 3), a small pool of connections, one transaction per call."""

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

    def _q(self, sql: str, args: tuple[Any, ...] = ()) -> list[tuple[Any, ...]]:
        with self._conn() as conn:
            cur = conn.execute(sql, args)
            return list(cur.fetchall()) if cur.description else []

    def ping(self) -> None:
        """Raise when the database is unreachable."""
        self._q("SELECT 1")

    @staticmethod
    def _fit(r: tuple[Any, ...]) -> FitRow:
        return FitRow(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8])

    _FIT = "id, volcano, label, input, params, result, note, created_by, created_at"

    def add_fit(self, f: FitRow) -> None:
        """Store a fit."""
        self._q(
            f"INSERT INTO fits ({self._FIT}) VALUES (%s, %s, %s, %s::jsonb, %s::jsonb, %s::jsonb, %s, %s, %s)",
            (
                f.id,
                f.volcano,
                f.label,
                json.dumps(f.input),
                json.dumps(f.params),
                json.dumps(f.result),
                f.note,
                f.created_by,
                f.created_at,
            ),
        )

    def fits(self, volcano: str | None, limit: int = 100) -> list[FitRow]:
        """Fits, newest first."""
        rows = self._q(
            f"SELECT {self._FIT} FROM fits WHERE (%s::text IS NULL OR volcano = %s) ORDER BY created_at DESC LIMIT %s",
            (volcano, volcano, limit),
        )
        return [self._fit(r) for r in rows]

    def fit(self, fit_id: str) -> FitRow | None:
        """One fit."""
        rows = self._q(f"SELECT {self._FIT} FROM fits WHERE id = %s", (fit_id,))
        return self._fit(rows[0]) if rows else None

    def delete_fit(self, fit_id: str) -> bool:
        """Remove a fit."""
        return bool(self._q("DELETE FROM fits WHERE id = %s RETURNING id", (fit_id,)))

    def put_ccf(self, volcano: str, pair: str, day: date, signature: str, c: CcfDay) -> None:
        """Store one day's correlation."""
        self._q(
            "INSERT INTO ccfs (volcano, pair, day, signature, windows, data) VALUES (%s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (volcano, pair, signature, day) DO UPDATE SET windows = EXCLUDED.windows, "
            "data = EXCLUDED.data, computed_at = now()",
            (volcano, pair, day, signature, c.windows, c.data),
        )

    def ccf_days(self, volcano: str, pair: str, signature: str) -> set[date]:
        """The days stored for the pair."""
        rows = self._q(
            "SELECT day FROM ccfs WHERE volcano = %s AND pair = %s AND signature = %s", (volcano, pair, signature)
        )
        return {r[0] for r in rows}

    def ccfs(self, volcano: str, pair: str, signature: str, start: date, end: date) -> list[CcfDay]:
        """The pair's days in [start, end]."""
        rows = self._q(
            "SELECT day, windows, data FROM ccfs WHERE volcano = %s AND pair = %s AND signature = %s "
            "AND day BETWEEN %s AND %s ORDER BY day",
            (volcano, pair, signature, start, end),
        )
        return [CcfDay(r[0], r[1], bytes(r[2])) for r in rows]

    def delete_ccfs(self, volcano: str, from_day: date) -> int:
        """Forget a volcano's correlations from a day on."""
        return len(self._q("DELETE FROM ccfs WHERE volcano = %s AND day >= %s RETURNING 1", (volcano, from_day)))

    def replace_dvv(self, volcano: str, pair: str, rows: list[DvvRow]) -> None:
        """Replace a pair's dv/v series."""
        with self._conn() as conn:
            conn.execute("DELETE FROM dvv WHERE volcano = %s AND pair = %s", (volcano, pair))
            with conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO dvv (volcano, pair, day, dvv, cc, err) VALUES (%s, %s, %s, %s, %s, %s)",
                    [(volcano, pair, r.day, r.dvv, r.cc, r.err) for r in rows],
                )

    def dvv(self, volcano: str, pair: str | None, start: date, end: date) -> list[DvvRow]:
        """dv/v rows in [start, end]."""
        rows = self._q(
            "SELECT pair, day, dvv, cc, err FROM dvv WHERE volcano = %s AND (%s::text IS NULL OR pair = %s) "
            "AND day BETWEEN %s AND %s ORDER BY pair, day",
            (volcano, pair, pair, start, end),
        )
        return [DvvRow(*r) for r in rows]

    def request_recompute(self, r: Recompute) -> None:
        """Ask for a recompute."""
        self._q(
            "INSERT INTO recompute (volcano, from_day, requested_by, requested_at) VALUES (%s, %s, %s, %s) "
            "ON CONFLICT (volcano) DO UPDATE SET from_day = LEAST(recompute.from_day, EXCLUDED.from_day), "
            "requested_by = EXCLUDED.requested_by, requested_at = EXCLUDED.requested_at",
            (r.volcano, r.from_day, r.requested_by, r.requested_at),
        )

    def recompute(self, volcano: str) -> Recompute | None:
        """The pending request."""
        rows = self._q(
            "SELECT volcano, from_day, requested_by, requested_at FROM recompute WHERE volcano = %s", (volcano,)
        )
        return Recompute(*rows[0]) if rows else None

    def done_recompute(self, volcano: str, at: datetime) -> None:
        """Drop a request made before at."""
        self._q("DELETE FROM recompute WHERE volcano = %s AND requested_at <= %s", (volcano, at))
