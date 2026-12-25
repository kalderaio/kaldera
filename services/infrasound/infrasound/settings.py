"""Each volcano's infrasound arrays as a versioned settings document in the service's own database.

The scope is the volcano id. The document lists the arrays (each with its elements, the channel they record on and an
optional seismic channel for the acoustic-seismic ratio), how windows are processed, how arrivals are told apart and
when an explosion raises an alarm. An element without coordinates takes its station's position from FDSN station
metadata; the vent is the registry's volcano unless the document places it. Every change is a new version with who,
when and why; a NULL document removes the volcano.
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
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from .detect import Criteria

LOG = logging.getLogger("infrasound.settings")
KIND = "infrasound.arrays"
_SCOPE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")
_STATION = re.compile(r"^[A-Z0-9]{1,8}\.[A-Z0-9-]{1,8}$")
_CHANNEL = re.compile(r"^[A-Z0-9]{3}$")
_LOCATION = re.compile(r"^[A-Z0-9-]{0,2}$")
_SEISMIC = re.compile(r"^[A-Z0-9]{1,8}\.[A-Z0-9-]{1,8}\.[A-Z0-9-]{0,2}\.[A-Z0-9]{3}$")
_KEYS = {"vent", "arrays", "processing", "detection", "alarm"}


class Invalid(ValueError):
    """A document that does not validate (400)."""


class Conflict(Exception):
    """A change made on top of a version that is no longer current (409)."""


@dataclass(frozen=True)
class ElementConf:
    """One element as configured."""

    station: str  # NET.STA
    location: str = ""
    lon: float | None = None
    lat: float | None = None
    elevation_m: float | None = None

    @property
    def sid(self) -> str:
        """NET.STA.LOC.CHA without the channel."""
        return f"{self.station}.{self.location}"


@dataclass(frozen=True)
class ArrayConf:
    """One array as configured."""

    id: str
    volcano: str
    name: str
    channel: str
    elements: tuple[ElementConf, ...]
    seismic: str = ""  # NET.STA.LOC.CHA


@dataclass(frozen=True)
class Processing:
    """How windows are made."""

    band_hz: tuple[float, float] = (0.5, 5.0)
    window_s: float = 30.0
    step_s: float = 10.0
    lag_s: float = 120.0  # how long after real time a window is processed, so late data is in


@dataclass(frozen=True)
class Alarm:
    """When explosions raise an alarm."""

    window_min: int = 30
    watch_reduced_pa: float = 5.0
    warning_reduced_pa: float = 50.0


@dataclass(frozen=True)
class VolcanoConf:
    """One volcano's document, parsed."""

    volcano: str
    vent: tuple[float, float] | None
    arrays: tuple[ArrayConf, ...]
    processing: Processing = field(default_factory=Processing)
    criteria: Criteria = field(default_factory=Criteria)
    alarm: Alarm = field(default_factory=Alarm)


def _num(d: dict[str, Any], key: str, default: float, lo: float, hi: float, where: str) -> float:
    v = d.get(key, default)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
        raise Invalid(f"{where}{key} must be a number from {lo:g} to {hi:g}")
    return float(v)


def _pair(
    d: dict[str, Any], key: str, default: tuple[float, float], lo: float, hi: float, where: str
) -> tuple[float, float]:
    v = d.get(key, list(default))
    if (
        not isinstance(v, list)
        or len(v) != 2
        or not all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v)
        or not lo <= v[0] < v[1] <= hi
    ):
        raise Invalid(f"{where}{key} is [low, high] with {lo:g} <= low < high <= {hi:g}")
    return float(v[0]), float(v[1])


def _obj(d: Any, where: str, keys: set[str]) -> dict[str, Any]:  # noqa: ANN401
    if d is None:
        return {}
    if not isinstance(d, dict):
        raise Invalid(f"{where} must be an object")
    unknown = set(d) - keys
    if unknown:
        raise Invalid(f"{where}: unknown fields {', '.join(sorted(unknown))}")
    return d


def _lonlat(d: dict[str, Any], where: str) -> tuple[float, float] | None:
    if "lon" not in d and "lat" not in d:
        return None
    lon, lat = d.get("lon"), d.get("lat")
    if not all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in (lon, lat)):
        raise Invalid(f"{where}: lon and lat are numbers, given together")
    assert isinstance(lon, (int, float)) and isinstance(lat, (int, float))
    if not (-180 <= lon <= 180 and -90 <= lat <= 90):
        raise Invalid(f"{where}: lon or lat out of range")
    return float(lon), float(lat)


def parse(scope: str, doc: Any) -> VolcanoConf:  # noqa: ANN401
    """The document checked and parsed; Invalid otherwise."""
    if not _SCOPE.match(scope):
        raise Invalid(f"{scope!r} is not a volcano id (lower-case letters, digits and dashes)")
    d = _obj(doc, "the document", _KEYS)
    if not isinstance(doc, dict):
        raise Invalid("the document must be an object")
    vent = _lonlat(_obj(d.get("vent"), "vent", {"lon", "lat"}), "vent")
    raw = d.get("arrays")
    if not isinstance(raw, list) or not raw:
        raise Invalid("arrays: at least one array")
    arrays = []
    for i, a in enumerate(raw):
        w = f"arrays[{i}]"
        a = _obj(a, w, {"id", "name", "channel", "elements", "seismic"})
        aid = a.get("id")
        if not isinstance(aid, str) or not _ID.match(aid):
            raise Invalid(f"{w}.id: letters, digits, _ and -, at most 32")
        name = a.get("name", aid)
        if not isinstance(name, str) or len(name) > 80:
            raise Invalid(f"{w}.name: at most 80 characters")
        ch = a.get("channel", "BDF")
        if not isinstance(ch, str) or not _CHANNEL.match(ch):
            raise Invalid(f"{w}.channel: three letters or digits (BDF, HDF)")
        seis = a.get("seismic", "")
        if not isinstance(seis, str) or (seis and not _SEISMIC.match(seis)):
            raise Invalid(f"{w}.seismic: NET.STA.LOC.CHA, e.g. XX.ST01..HHZ")
        els = a.get("elements")
        if not isinstance(els, list) or not 3 <= len(els) <= 30:
            raise Invalid(f"{w}.elements: 3 to 30 elements")
        parsed = []
        for j, e in enumerate(els):
            we = f"{w}.elements[{j}]"
            e = _obj(e, we, {"station", "location", "lon", "lat", "elevation_m"})
            st, loc = e.get("station"), e.get("location", "")
            if not isinstance(st, str) or not _STATION.match(st):
                raise Invalid(f"{we}.station: NET.STA")
            if not isinstance(loc, str) or not _LOCATION.match(loc):
                raise Invalid(f"{we}.location: up to two letters or digits")
            ll = _lonlat(e, we)
            elev = e.get("elevation_m")
            if elev is not None and (
                not isinstance(elev, (int, float)) or isinstance(elev, bool) or not -500 <= elev <= 9000
            ):
                raise Invalid(f"{we}.elevation_m: -500 to 9000")
            parsed.append(
                ElementConf(
                    st, loc, ll[0] if ll else None, ll[1] if ll else None, float(elev) if elev is not None else None
                )
            )
        if len({p.sid for p in parsed}) != len(parsed):
            raise Invalid(f"{w}.elements: each station and location once")
        arrays.append(ArrayConf(aid, scope, name, ch, tuple(parsed), seis))
    if len({a.id for a in arrays}) != len(arrays):
        raise Invalid("arrays: ids must be unique")
    p = _obj(d.get("processing"), "processing", {"band_hz", "window_s", "step_s", "lag_s"})
    proc = Processing(
        _pair(p, "band_hz", (0.5, 5.0), 0.01, 40, "processing."),
        _num(p, "window_s", 30, 2, 600, "processing."),
        _num(p, "step_s", 10, 0.5, 600, "processing."),
        _num(p, "lag_s", 120, 0, 3600, "processing."),
    )
    if proc.step_s > proc.window_s:
        raise Invalid("processing.step_s must be at most window_s")
    if 1 / proc.band_hz[0] > proc.window_s:
        raise Invalid("processing: the window must hold at least one period of the band's low corner")
    k = _obj(
        d.get("detection"),
        "detection",
        {
            "min_correlation",
            "velocity_m_s",
            "baz_tolerance_deg",
            "max_residual_s",
            "gap_s",
            "explosion_max_s",
            "explosion_min_reduced_pa",
            "degassing_min_s",
        },
    )
    crit = Criteria(
        _num(k, "min_correlation", 0.6, 0.1, 0.99, "detection."),
        _pair(k, "velocity_m_s", (280.0, 450.0), 100, 2000, "detection."),
        _num(k, "baz_tolerance_deg", 10, 1, 90, "detection."),
        _num(k, "max_residual_s", 0.05, 0.001, 5, "detection."),
        _num(k, "gap_s", 20, 0, 600, "detection."),
        _num(k, "explosion_max_s", 30, 1, 600, "detection."),
        _num(k, "explosion_min_reduced_pa", 1, 0, 1e5, "detection."),
        _num(k, "degassing_min_s", 120, 10, 86400, "detection."),
    )
    if crit.degassing_min_s <= crit.explosion_max_s:
        raise Invalid("detection.degassing_min_s must be above explosion_max_s")
    al = _obj(d.get("alarm"), "alarm", {"window_min", "watch_reduced_pa", "warning_reduced_pa"})
    alarm = Alarm(
        int(_num(al, "window_min", 30, 1, 1440, "alarm.")),
        _num(al, "watch_reduced_pa", 5, 0, 1e5, "alarm."),
        _num(al, "warning_reduced_pa", 50, 0, 1e5, "alarm."),
    )
    if alarm.warning_reduced_pa < alarm.watch_reduced_pa:
        raise Invalid("alarm.warning_reduced_pa must be at least watch_reduced_pa")
    return VolcanoConf(scope, vent, tuple(arrays), proc, crit, alarm)


def validate(scope: str, doc: Any) -> dict[str, Any]:  # noqa: ANN401
    """The document checked and normalised (keys sorted); Invalid otherwise."""
    parse(scope, doc)
    out: dict[str, Any] = json.loads(json.dumps(doc, sort_keys=True))
    return out


def check_unique(scope: str, doc: dict[str, Any], others: dict[str, dict[str, Any]]) -> None:
    """Array ids name one array across every volcano (the stored windows and detections are keyed by them)."""
    mine = {a["id"] for a in doc.get("arrays") or []}
    for vid, other in others.items():
        if vid == scope or other is None:
            continue
        clash = mine & {a["id"] for a in other.get("arrays") or []}
        if clash:
            raise Invalid(f"arrays {', '.join(sorted(clash))} already belong to {vid}")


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


class SettingsStore(Protocol):
    """Where the documents live."""

    def current(self) -> dict[str, Entry]:
        """Every scope's latest version, removed scopes left out."""

    def history(self, scope: str) -> list[Entry]:
        """A scope's versions, newest first."""

    def write(self, changes: list[tuple[str, int, dict[str, Any] | None]], by: str, note: str) -> list[Entry]:
        """Write each scope's next version on top of the version given (0: new), all or nothing."""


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


class PgSettings:
    """The documents in the service's Postgres (table array_settings)."""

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
                "SELECT DISTINCT ON (scope) scope, version, doc, updated_by, updated_at, note FROM array_settings"
                " ORDER BY scope, version DESC"
            ).fetchall()
        return {r[0]: self._entry(r) for r in rows if r[2] is not None}

    def history(self, scope: str) -> list[Entry]:
        """A scope's versions, newest first."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT scope, version, doc, updated_by, updated_at, note FROM array_settings WHERE scope = %s"
                " ORDER BY version DESC LIMIT 200",
                (scope,),
            ).fetchall()
        return [self._entry(r) for r in rows]

    def write(self, changes: list[tuple[str, int, dict[str, Any] | None]], by: str, note: str) -> list[Entry]:
        """Write each scope's next version on top of the version given (0: new), all or nothing."""
        from psycopg.types.json import Jsonb

        out = []
        with self._conn() as c:
            c.execute("SELECT pg_advisory_xact_lock(%s)", (0x1F4A_0126,))
            for scope, base, doc in changes:
                row = c.execute(
                    "SELECT COALESCE(MAX(version), 0) FROM array_settings WHERE scope = %s", (scope,)
                ).fetchone()
                have = row[0] if row else 0
                if have != base:
                    raise Conflict(f"{scope} is at version {have}, not {base}")
                r = c.execute(
                    "INSERT INTO array_settings (scope, version, doc, updated_by, note) VALUES (%s, %s, %s, %s, %s)"
                    " RETURNING scope, version, doc, updated_by, updated_at, note",
                    (scope, base + 1, Jsonb(doc) if doc is not None else None, by, note),
                ).fetchone()
                out.append(self._entry(r))
        return out


def configs(store: SettingsStore) -> dict[str, VolcanoConf]:
    """Every volcano's parsed document; one that no longer parses is left out and logged."""
    out = {}
    for scope, e in store.current().items():
        try:
            out[scope] = parse(scope, e.doc)
        except Invalid as err:
            LOG.warning("settings left out", extra={"scope": scope, "error": str(err)})
    return out


def seed(store: SettingsStore, path: Path) -> bool:
    """Write the export file's scopes when the store holds no document (first start). A missing file seeds nothing."""
    if store.current() or not path.is_file():
        return False
    ex = json.loads(path.read_text())
    if ex.get("kind") != KIND:
        raise Invalid(f"{path} holds {ex.get('kind')!r}, not {KIND!r}")
    docs = {k: validate(k, v) for k, v in (ex.get("scopes") or {}).items()}
    for k, v in docs.items():
        check_unique(k, v, docs)
    if docs:
        store.write([(k, 0, v) for k, v in sorted(docs.items())], "seed", f"first start, from {path.name}")
    return bool(docs)


def audit(actor: str, action: str, scope: str, version: int, via: str = "") -> None:
    """One audit line per change; via is the service that acted for the person, if any."""
    extra: dict[str, object] = {"audit": True, "actor": actor, "action": action, "scope": scope, "version": version}
    if via:
        extra["via"] = via
    LOG.info("settings changed", extra=extra)
