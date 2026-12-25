"""A service's connections to its own Postgres."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

__all__ = ["PgPool"]


class PgPool:
    """The base of a service's Postgres store (psycopg 3): _conn() is one transaction on a pooled connection. At most
    size connections are kept open between uses; 0 opens one per use."""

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

        return Jsonb(v)

    def ping(self) -> None:
        """Raise when Postgres does not answer."""
        with self._conn() as c:
            c.execute("SELECT 1")
