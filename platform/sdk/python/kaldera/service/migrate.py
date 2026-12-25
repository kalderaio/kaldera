"""Versioned Postgres migrations, with the platform's rules: numbered files from 0001 without gaps, recorded with a
checksum (a changed applied file stops every start), forward only, one migrator at a time (advisory lock), one
transaction per migration with lock and statement timeouts, and lint against unsafe statements."""

from __future__ import annotations

import hashlib
import logging
import re
import socket
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

__all__ = ["Migration", "MigrationError", "Migrations"]

_FILE = re.compile(r"^(\d{4})_([a-z0-9_]+)\.sql$")


class MigrationError(Exception):
    """A migration problem: layout, lint, drift, a newer database or a pending migration in check mode."""


@dataclass
class Migration:
    """One SQL file."""

    version: int
    name: str
    sql: str
    checksum: str
    allow: set[str] = field(default_factory=set)


_LINT = [
    ("destructive", re.compile(r"\b(DROP\s+(TABLE|COLUMN|INDEX|SCHEMA|TYPE)|TRUNCATE)\b", re.I)),
    ("rename", re.compile(r"\bRENAME\b", re.I)),
    ("rewrite", re.compile(r"\bALTER\s+COLUMN\s+\w+\s+(SET\s+DATA\s+)?TYPE\b", re.I)),
    ("blocking-index", re.compile(r"\bCREATE\s+(UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY)", re.I)),
    (
        "non-idempotent",
        re.compile(r"\bCREATE\s+(TABLE|(UNIQUE\s+)?INDEX)\s+(?!IF\s+NOT\s+EXISTS)(?!CONCURRENTLY)", re.I),
    ),
]


def _applied(conn: Any) -> dict[int, str]:  # noqa: ANN401 (a psycopg connection)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, name text NOT NULL, "
        "checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now(), duration_ms integer NOT NULL, "
        "host text NOT NULL)"
    )
    conn.commit()
    return {int(v): str(c) for v, c in conn.execute("SELECT version, checksum FROM schema_migrations").fetchall()}


def _verify(applied: dict[int, str], migrations: list[Migration], allow_ahead: bool) -> list[Migration]:
    known = {m.version: m for m in migrations}
    for v, c in applied.items():
        if v not in known:
            if not allow_ahead:
                raise MigrationError("the database has migrations this release does not know: run the newer release")
        elif known[v].checksum != c:
            raise MigrationError(f"applied migration {v:04d} was changed; fix mistakes with a new migration")
    return [m for m in migrations if m.version not in applied]


class Migrations:
    """A service's migration files, and the advisory lock that lets one migrator run at a time."""

    def __init__(self, service: str, directory: Path, lock_key: int) -> None:
        self.directory = directory
        self.lock_key = lock_key
        self.log = logging.getLogger(f"{service}.migrate")

    def load(self) -> list[Migration]:
        """Every migration in order, after checking numbering and lint."""
        out: list[Migration] = []
        for p in sorted(self.directory.glob("*.sql")):
            m = _FILE.match(p.name)
            if not m:
                raise MigrationError(f"{p.name}: migrations are named NNNN_name.sql")
            sql = p.read_text()
            allow: set[str] = set()
            for line in sql.splitlines():
                if line.startswith("-- migrate:allow "):
                    allow |= {r.strip() for r in line.removeprefix("-- migrate:allow ").split(",")}
            out.append(Migration(int(m[1]), m[2], sql, hashlib.sha256(sql.encode()).hexdigest(), allow))
        for i, mg in enumerate(out, 1):
            if mg.version != i:
                raise MigrationError(f"migration {mg.version:04d}: numbering must run from 0001 without gaps")
            body = "\n".join(x for x in mg.sql.splitlines() if not x.strip().startswith("--"))
            for rule, rx in _LINT:
                if rule not in mg.allow and rx.search(body):
                    name = f"{mg.version:04d}_{mg.name}"
                    raise MigrationError(f"{name}: unsafe ({rule}); add -- migrate:allow {rule} if intended")
        return out

    def check(self, conn: Any) -> None:  # noqa: ANN401
        """Refuse to start while migrations are pending; a database ahead of the release is accepted."""
        pending = _verify(_applied(conn), self.load(), allow_ahead=True)
        if pending:
            raise MigrationError(f"{len(pending)} migration(s) pending: run `app.py migrate`")

    def up(
        self,
        conn: Any,  # noqa: ANN401
        lock_timeout_ms: int = 5000,
        statement_timeout_ms: int = 600_000,
    ) -> list[int]:
        """Apply every pending migration under the advisory lock; returns the versions applied."""
        migrations = self.load()
        conn.execute("SELECT pg_advisory_lock(%s)", (self.lock_key,))
        try:
            pending = _verify(_applied(conn), migrations, allow_ahead=False)
            done = []
            for m in pending:
                t0 = time.monotonic()
                with conn.transaction():
                    conn.execute(f"SET LOCAL lock_timeout = '{int(lock_timeout_ms)}ms'")
                    conn.execute(f"SET LOCAL statement_timeout = '{int(statement_timeout_ms)}ms'")
                    conn.execute(m.sql)
                    conn.execute(
                        "INSERT INTO schema_migrations (version, name, checksum, duration_ms, host) "
                        "VALUES (%s, %s, %s, %s, %s)",
                        (m.version, m.name, m.checksum, int((time.monotonic() - t0) * 1000), socket.gethostname()),
                    )
                self.log.info("migrated", extra={"version": m.version, "migration": m.name})
                done.append(m.version)
            conn.commit()
            return done
        finally:
            conn.execute("SELECT pg_advisory_unlock(%s)", (self.lock_key,))
            conn.commit()

    def prepare(self, url: str, auto: bool = True, attempts: int = 30, wait_s: float = 2.0) -> None:
        """Before a service starts: apply what is pending, or with auto off refuse to start while anything is. Waits
        for a database that is not reachable yet."""
        import psycopg

        for attempt in range(1, attempts + 1):
            try:
                with psycopg.connect(url, autocommit=True, connect_timeout=5) as conn:
                    if auto:
                        done = self.up(conn)
                        if done:
                            self.log.info("migrations applied", extra={"versions": done})
                    else:
                        self.check(conn)
                return
            except psycopg.OperationalError as e:
                if attempt == attempts:
                    raise
                self.log.warning("database not reachable yet", extra={"error": str(e)})
                time.sleep(wait_s)
