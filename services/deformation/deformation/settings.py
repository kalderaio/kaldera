"""Each volcano's geodetic network as a versioned settings document in the service's own database.

The scope is the volcano id; the document names the reference station, the GNSS stations with their roles, receivers
and antennas, the tiltmeters and the EDM lines. Positions of registry sites and of the volcano come from the
registry; a document gives coordinates only for what the registry does not know (a far reference station, a
reflector). Every change is a new version with who, when and why; a NULL document removes the volcano.
"""

from __future__ import annotations

import json
import logging
import math
import re
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from .network import network_of

LOG = logging.getLogger("deformation.settings")
KIND = "deformation.network"
_SCOPE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_KEYS = {"summit", "reference", "stations", "tilt", "edm"}


class Invalid(ValueError):
    """A document that does not validate (400)."""


class Conflict(Exception):
    """A change made on top of a version that is no longer current (409)."""


@dataclass(frozen=True)
class Entry:
    """One version of one scope's document."""

    scope: str
    version: int
    doc: dict[str, Any] | None
    updated_by: str
    updated_at: datetime
    note: str = ""

    def out(self) -> dict[str, Any]:
        """The API form."""
        return {
            "scope": self.scope,
            "version": self.version,
            "doc": self.doc,
            "updated_by": self.updated_by,
            "updated_at": self.updated_at.isoformat().replace("+00:00", "Z"),
            "note": self.note,
        }


def validate(scope: str, doc: Any) -> dict[str, Any]:  # noqa: ANN401
    """The document checked and normalised; Invalid otherwise."""
    if not _SCOPE.match(scope):
        raise Invalid(f"{scope!r} is not a volcano id (lower-case letters, digits and dashes)")
    if not isinstance(doc, dict):
        raise Invalid("the document must be an object")
    unknown = set(doc) - _KEYS
    if unknown:
        raise Invalid(f"unknown fields: {', '.join(sorted(unknown))}")
    if not doc.get("stations"):
        raise Invalid("a network needs at least one station")
    try:
        net = network_of(scope, doc)
    except (KeyError, TypeError, ValueError) as e:
        raise Invalid(f"{scope}: {e}") from e
    for st in net.stations:
        if st.role not in ("monitoring", "reference"):
            raise Invalid(f"station {st.code}: role is monitoring or reference")
        if math.isnan(st.lon) and not st.site_id:
            raise Invalid(f"station {st.code}: give a registry site_id, or lon and lat")
        if not math.isnan(st.lon) and not (-180 <= st.lon <= 180 and -90 <= st.lat <= 90):
            raise Invalid(f"station {st.code}: lon or lat out of range")
    for line in net.edm:
        for p in (line.benchmark, line.reflector):
            if math.isnan(p.lon) and not p.site_id:
                raise Invalid(f"EDM line {line.id}: {p.name} needs a registry site_id, or lon and lat")
        if line.interval_days < 1:
            raise Invalid(f"EDM line {line.id}: interval_days must be at least 1")
    if len({x.id for x in net.edm}) != len(net.edm):
        raise Invalid("EDM line ids must be unique")
    out: dict[str, Any] = json.loads(json.dumps(doc, sort_keys=True))
    return out


def check_unique(scope: str, doc: dict[str, Any], others: dict[str, dict[str, Any]]) -> None:
    """Station codes and EDM line ids name one thing across every volcano (the stored series are keyed by them)."""
    mine = {s["code"] for s in doc.get("stations") or []}
    lines = {e["id"] for e in doc.get("edm") or []}
    for vid, other in others.items():
        if vid == scope or other is None:
            continue
        clash = mine & {s["code"] for s in other.get("stations") or []}
        if clash:
            raise Invalid(f"stations {', '.join(sorted(clash))} already belong to {vid}")
        clash = lines & {e["id"] for e in other.get("edm") or []}
        if clash:
            raise Invalid(f"EDM lines {', '.join(sorted(clash))} already belong to {vid}")


def diff(old: Any, new: Any, path: str = "") -> list[dict[str, Any]]:  # noqa: ANN401
    """The leaves that differ, as {path, old, new}."""
    if isinstance(old, dict) and isinstance(new, dict):
        out: list[dict[str, Any]] = []
        for k in sorted(set(old) | set(new)):
            out += diff(old.get(k), new.get(k), f"{path}.{k}" if path else k)
        return out
    if isinstance(old, list) and isinstance(new, list) and len(old) == len(new):
        return [c for i, (a, b) in enumerate(zip(old, new, strict=True)) for c in diff(a, b, f"{path}[{i}]")]
    return [] if old == new else [{"path": path or "$", "old": old, "new": new}]


class SettingsStore(Protocol):
    """Where the documents live."""

    def current(self) -> dict[str, Entry]:
        """Every scope's latest version, removed scopes left out."""

    def history(self, scope: str) -> list[Entry]:
        """A scope's versions, newest first."""

    def write(self, changes: list[tuple[str, int, dict[str, Any] | None]], by: str, note: str) -> list[Entry]:
        """Write each scope's next version on top of the version given (0: new), all or nothing."""

    def stamp(self) -> str:
        """Changes whenever a document does."""


class MemorySettings:
    """The documents in memory (tests, trials)."""

    def __init__(self) -> None:
        self._rows: list[Entry] = []
        self._lock = threading.Lock()

    def current(self) -> dict[str, Entry]:
        """Every scope's latest version, removed scopes left out."""
        with self._lock:
            latest: dict[str, Entry] = {}
            for e in self._rows:
                latest[e.scope] = e
            return {k: replace(v, doc=deepcopy(v.doc)) for k, v in latest.items() if v.doc is not None}

    def history(self, scope: str) -> list[Entry]:
        """A scope's versions, newest first."""
        with self._lock:
            return [replace(e, doc=deepcopy(e.doc)) for e in reversed(self._rows) if e.scope == scope]

    def write(self, changes: list[tuple[str, int, dict[str, Any] | None]], by: str, note: str) -> list[Entry]:
        """Write each scope's next version on top of the version given (0: new), all or nothing."""
        with self._lock:
            latest: dict[str, int] = {}
            for e in self._rows:
                latest[e.scope] = e.version
            for scope, base, _ in changes:
                if latest.get(scope, 0) != base:
                    raise Conflict(f"{scope} is at version {latest.get(scope, 0)}, not {base}")
            now = datetime.now(timezone.utc)
            out = [Entry(s, base + 1, deepcopy(doc), by, now, note) for s, base, doc in changes]
            self._rows += out
            return out

    def stamp(self) -> str:
        """Changes whenever a document does."""
        with self._lock:
            return str(len(self._rows))


class PgSettings:
    """The documents in the service's Postgres (table network_settings)."""

    def __init__(self, url: str) -> None:
        import psycopg

        self._psycopg = psycopg
        self.url = url

    @contextmanager
    def _conn(self) -> Iterator[Any]:
        with self._psycopg.connect(self.url, connect_timeout=5, autocommit=True) as conn, conn.transaction():
            yield conn

    @staticmethod
    def _entry(row: Any) -> Entry:  # noqa: ANN401
        return Entry(row[0], row[1], row[2], row[3], row[4], row[5])

    def current(self) -> dict[str, Entry]:
        """Every scope's latest version, removed scopes left out."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT DISTINCT ON (scope) scope, version, doc, updated_by, updated_at, note FROM network_settings"
                " ORDER BY scope, version DESC"
            ).fetchall()
        return {r[0]: self._entry(r) for r in rows if r[2] is not None}

    def history(self, scope: str) -> list[Entry]:
        """A scope's versions, newest first."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT scope, version, doc, updated_by, updated_at, note FROM network_settings WHERE scope = %s"
                " ORDER BY version DESC LIMIT 200",
                (scope,),
            ).fetchall()
        return [self._entry(r) for r in rows]

    def write(self, changes: list[tuple[str, int, dict[str, Any] | None]], by: str, note: str) -> list[Entry]:
        """Write each scope's next version on top of the version given (0: new), all or nothing."""
        from psycopg.types.json import Jsonb

        out = []
        with self._conn() as c:
            c.execute("SELECT pg_advisory_xact_lock(%s)", (0x0DEF5E77,))
            for scope, base, doc in changes:
                row = c.execute(
                    "SELECT COALESCE(MAX(version), 0) FROM network_settings WHERE scope = %s", (scope,)
                ).fetchone()
                if (row[0] if row else 0) != base:
                    raise Conflict(f"{scope} is at version {row[0] if row else 0}, not {base}")
                r = c.execute(
                    "INSERT INTO network_settings (scope, version, doc, updated_by, note) VALUES (%s, %s, %s, %s, %s)"
                    " RETURNING scope, version, doc, updated_by, updated_at, note",
                    (scope, base + 1, Jsonb(doc) if doc is not None else None, by, note),
                ).fetchone()
                out.append(self._entry(r))
        return out

    def stamp(self) -> str:
        """Changes whenever a document does."""
        with self._conn() as c:
            row = c.execute("SELECT COALESCE(MAX(seq), 0) FROM network_settings").fetchone()
        return str(row[0] if row else 0)


def seed(store: SettingsStore, path: Path) -> bool:
    """Write the export file at path when the store holds no document (first start). A missing file seeds nothing."""
    if store.current() or not path.is_file():
        return False
    ex = json.loads(path.read_text())
    if ex.get("kind") != KIND:
        raise Invalid(f"{path} holds {ex.get('kind')!r}, not {KIND!r}")
    docs = {k: validate(k, v) for k, v in (ex.get("scopes") or {}).items()}
    for k, v in docs.items():
        check_unique(k, v, docs)
    store.write([(k, 0, v) for k, v in sorted(docs.items())], "seed", f"first start, from {path.name}")
    return True


def audit(actor: str, action: str, scope: str, version: int, via: str = "") -> None:
    """One audit line per change."""
    extra: dict[str, Any] = {"audit": True, "actor": actor, "action": action, "scope": scope, "version": version}
    if via:
        extra["via"] = via
    LOG.info("settings changed", extra=extra)
