"""The HTTP API of contracts/openapi/infrasound.yaml: routes, the permission each needs, and the rules."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import unquote

from . import alarms
from .authz import Caller
from .cameras import Camera
from .cameras import Invalid as CameraInvalid
from .cameras import parse as parse_camera
from .catalogue import iso
from .pipeline import ArrayProcessor, CameraProcessor
from .settings import KIND, Invalid, SettingsStore, VolcanoConf, audit, check_unique, configs, diff, validate
from .settings import Conflict as SettingsConflict
from .store import CameraDetection, Conflict, DetectionRow, Store

READ = "infrasound.arrays.read"
DOME = "infrasound.dome.read"
SETTINGS_READ = "infrasound.settings.read"
SETTINGS_UPDATE = "infrasound.settings.update"
CAMERAS_UPDATE = "infrasound.cameras.update"
BASE = "//infrasound.kaldera.io/"
MAX_WINDOW_DAYS = 7
MAX_SPAN_DAYS = 92
UTC = timezone.utc


class ApiError(Exception):
    """An error with its HTTP status."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass
class Request:
    """What a handler sees."""

    query: dict[str, list[str]]
    params: dict[str, str]
    body: Any
    caller: Caller
    status: int = 200
    extra: dict[str, Any] = field(default_factory=dict)

    def q(self, key: str) -> str | None:
        """The first value of a query parameter, or None."""
        v = self.query.get(key)
        return v[0] if v else None


@dataclass
class Reply:
    """A status and a JSON body (None for no content)."""

    status: int
    body: Any = None


Handler = Callable[[Request], Any]


def _finite(v: Any) -> Any:  # noqa: ANN401
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, dict):
        return {k: _finite(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_finite(x) for x in v]
    return v


def encode(body: Any) -> bytes:  # noqa: ANN401
    """JSON, with NaN and infinities as null."""
    try:
        return json.dumps(body, separators=(",", ":"), allow_nan=False, default=str).encode()
    except ValueError:
        return json.dumps(_finite(body), separators=(",", ":"), default=str).encode()


def parse_time(s: str | None, name: str, default: datetime) -> datetime:
    """An RFC 3339 query time; 400 when malformed."""
    if not s:
        return default
    try:
        t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError as e:
        raise ApiError(400, f"{name} must be an RFC 3339 time") from e
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def _obj(b: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(b, dict):
        raise ApiError(400, "the body must be a JSON object")
    return b


def _ms(t: datetime) -> int:
    return int(t.timestamp() * 1000)


def detection_out(d: DetectionRow) -> dict[str, Any]:
    """The API form of a detection."""
    return {
        "name": f"{BASE}detections/{d.id}",
        "id": d.id,
        "volcano": d.volcano,
        "array_id": d.array_id,
        "kind": d.kind,
        "onset": iso(d.onset),
        "origin": iso(d.origin),
        "duration_s": d.duration_s,
        "baz_deg": d.baz_deg,
        "baz_dev_deg": d.baz_dev_deg,
        "velocity_m_s": d.velocity_m_s,
        "correlation": d.correlation,
        "peak_pa": d.peak_pa,
        "reduced_pa": d.reduced_pa,
        "distance_km": d.distance_km,
        "asr": d.asr,
        "seismic_um_s": d.seismic_um_s,
        "event_id": d.event_id,
        "catalogue": d.catalogue,
        "simulated": d.simulated,
    }


def camera_detection_out(d: CameraDetection) -> dict[str, Any]:
    """The API form of a camera detection."""
    return {
        "id": d.id,
        "sid": d.sid,
        "volcano": d.volcano,
        "time": iso(d.t),
        "roi_id": d.roi_id,
        "kind": d.kind,
        "value": d.value,
        "event_id": d.event_id,
        "event_type": d.event_type,
    }


class Api:
    """Route table and handlers."""

    def __init__(
        self,
        store: Store,
        settings: SettingsStore,
        arrays: ArrayProcessor,
        cameras: CameraProcessor | None = None,
        volcanoes: Callable[[], dict[str, dict[str, Any]]] | None = None,
        streams: Callable[[], list[dict[str, Any]] | None] | None = None,
        seismic: Callable[[str, str, datetime, datetime], list[datetime] | None] | None = None,
        now: Callable[[], datetime] | None = None,
    ) -> None:
        self.store, self.settings, self.arrays, self.cams = store, settings, arrays, cameras
        self.volcanoes = volcanoes or (lambda: {})
        self.streams = streams or (lambda: None)
        self.seismic = seismic or (lambda *_: None)
        self.now = now or (lambda: datetime.now(UTC))
        self.routes: list[tuple[str, re.Pattern[str], str, Handler]] = []
        r = self.route
        r("GET", "/v1/arrays", READ, self.list_arrays)
        r("GET", "/v1/arrays/{id}/windows", READ, self.windows)
        r("GET", "/v1/detections", READ, self.detections)
        r("GET", "/v1/detections/{id}", READ, self.detection)
        r("GET", "/v1/alarms", READ, self.alarms)
        r("GET", "/v1/cameras", DOME, self.list_cameras)
        r("PUT", "/v1/cameras/{sid}", CAMERAS_UPDATE, self.put_camera)
        r("DELETE", "/v1/cameras/{sid}", CAMERAS_UPDATE, self.delete_camera)
        r("GET", "/v1/cameras/{sid}/profiles", DOME, self.profiles)
        r("GET", "/v1/cameras/{sid}/detections", DOME, self.camera_detections)
        r("GET", "/v1/cameras/{sid}/counts", DOME, self.counts)
        r("GET", "/v1/settings", SETTINGS_READ, self.settings_list)
        r("GET", "/v1/settings/export", SETTINGS_READ, self.settings_export)
        r("POST", "/v1/settings/import", SETTINGS_UPDATE, self.settings_import)
        r("GET", "/v1/settings/{scope}", SETTINGS_READ, self.settings_get)
        r("GET", "/v1/settings/{scope}/history", SETTINGS_READ, self.settings_history)
        r("PUT", "/v1/settings/{scope}", SETTINGS_UPDATE, self.settings_put)
        r("POST", "/v1/settings/{scope}/rollback", SETTINGS_UPDATE, self.settings_rollback)

    def route(self, method: str, pattern: str, permission: str, handler: Handler) -> None:
        """Add a route; {name} matches one path segment."""
        rx = re.compile("^" + re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", pattern) + "$")
        self.routes.append((method, rx, permission, handler))

    def match(self, method: str, path: str) -> tuple[str, Handler, dict[str, str]] | str | None:
        """The permission, handler and path parameters; "method" when only the method is wrong; None for 404."""
        seen = False
        for m, rx, perm, h in self.routes:
            g = rx.match(path)
            if g:
                if m == method:
                    return perm, h, {k: unquote(v) for k, v in g.groupdict().items()}
                seen = True
        return "method" if seen else None

    def refresh(self) -> None:
        """Nothing is cached between requests."""

    def confs(self) -> dict[str, VolcanoConf]:
        """Every volcano's arrays as configured now."""
        return configs(self.settings)

    def span(self, req: Request, default_h: float, max_days: float) -> tuple[datetime, datetime]:
        """The [from, to) of a request: to defaults to now, from to default_h before; at most max_days long."""
        end = parse_time(req.q("to"), "to", self.now())
        start = parse_time(req.q("from"), "from", end - timedelta(hours=default_h))
        if start >= end:
            raise ApiError(400, "from must be before to")
        if end - start > timedelta(days=max_days):
            raise ApiError(400, f"at most {max_days:g} days at a time")
        return start, end

    # --- arrays ---------------------------------------------------------------------------------

    def list_arrays(self, req: Request) -> Any:  # noqa: ANN401
        """Every array as placed, with its vent bearing and processing state."""
        want = req.q("volcano")
        names = self.volcanoes()
        now = self.now()
        vols, out = [], []
        for vid, conf in sorted(self.confs().items()):
            if want and vid != want:
                continue
            vent = conf.vent or self.arrays.vents(vid)
            vols.append(
                {
                    "id": vid,
                    "display_name": str((names.get(vid) or {}).get("display_name") or vid),
                    "vent": {"lon": vent[0], "lat": vent[1]} if vent else None,
                }
            )
            recent = self.store.detections(now - timedelta(hours=24), now + timedelta(seconds=1), volcano=vid)
            for arr in conf.arrays:
                lay = self.arrays.layout(conf, arr)
                st = self.arrays.state.get(arr.id)
                els, centre, aperture = [], None, 0.0
                if len(lay.elements) >= 1:
                    g = lay.geo
                    centre = {"lon": round(g.lon, 6), "lat": round(g.lat, 6)}
                    aperture = round(g.aperture_m, 1)
                    for e, x, y in zip(lay.elements, g.x, g.y, strict=True):
                        els.append(
                            {
                                "sid": e.sid,
                                "lon": e.lon,
                                "lat": e.lat,
                                "elevation_m": e.elevation_m,
                                "x_m": round(float(x), 2),
                                "y_m": round(float(y), 2),
                            }
                        )
                vb = lay.vent_bearing()
                mine = [d for d in recent if d.array_id == arr.id]
                at, _ = self.store.cursor(f"array:{arr.id}")
                out.append(
                    {
                        "name": f"{BASE}arrays/{arr.id}",
                        "id": arr.id,
                        "volcano": vid,
                        "label": arr.name,
                        "channel": arr.channel,
                        "seismic": arr.seismic or None,
                        "centre": centre,
                        "aperture_m": aperture,
                        "elements": els,
                        "missing": lay.missing,
                        "vent": None
                        if vb is None
                        else {"azimuth_deg": round(vb[0], 2), "distance_km": round(vb[1], 3)},
                        "processed_to": iso(at) if at else None,
                        "error": st.error if st else "",
                        "simulated": self.arrays.waves.simulated,
                        "counts_24h": {
                            "explosion": sum(1 for d in mine if d.kind == "explosion"),
                            "degassing": sum(1 for d in mine if d.kind == "degassing"),
                        },
                        "last_detection": detection_out(mine[0]) if mine else None,
                        "processing": {
                            "band_hz": list(conf.processing.band_hz),
                            "window_s": conf.processing.window_s,
                            "step_s": conf.processing.step_s,
                            "min_correlation": conf.criteria.min_correlation,
                            "velocity_m_s": list(conf.criteria.velocity_m_s),
                            "baz_tolerance_deg": conf.criteria.baz_tolerance_deg,
                        },
                    }
                )
        return {"volcanoes": vols, "arrays": out}

    def _array(self, aid: str) -> tuple[VolcanoConf, Any]:
        for conf in self.confs().values():
            for a in conf.arrays:
                if a.id == aid:
                    return conf, a
        raise ApiError(404, "no such array")

    def windows(self, req: Request) -> Any:  # noqa: ANN401
        """An array's coherent windows as columns: time (ms), back-azimuth, velocity, correlation, RMS pressure."""
        conf, arr = self._array(req.params["id"])
        start, end = self.span(req, 6, MAX_WINDOW_DAYS)
        rows = [w for w in self.store.windows(arr.id, start, end) if w.baz_deg is not None]
        return {
            "array_id": arr.id,
            "from": iso(start),
            "to": iso(end),
            "step_s": conf.processing.step_s,
            "window_s": conf.processing.window_s,
            "t": [_ms(w.t) for w in rows],
            "baz_deg": [w.baz_deg for w in rows],
            "velocity_m_s": [w.velocity_m_s for w in rows],
            "correlation": [w.correlation for w in rows],
            "rms_pa": [w.rms_pa for w in rows],
        }

    def detections(self, req: Request) -> Any:  # noqa: ANN401
        """Detections, newest first."""
        start, end = self.span(req, 24 * 7, MAX_SPAN_DAYS)
        kind = req.q("kind")
        if kind not in (None, "explosion", "degassing"):
            raise ApiError(400, "kind is explosion or degassing")
        try:
            limit = int(req.q("limit") or 1000)
        except ValueError as e:
            raise ApiError(400, "limit must be a number") from e
        rows = self.store.detections(start, end, req.q("volcano"), req.q("array"), kind, max(1, min(limit, 5000)))
        return {"detections": [detection_out(d) for d in rows]}

    def detection(self, req: Request) -> Any:  # noqa: ANN401
        """One detection."""
        d = self.store.detection(req.params["id"])
        if d is None:
            raise ApiError(404, "no such detection")
        return detection_out(d)

    def alarms(self, req: Request) -> Any:  # noqa: ANN401
        """The explosion alarms standing now."""
        return {"alarms": alarms.standing(self.store, self.confs(), self.now(), req.q("volcano"))}

    # --- cameras --------------------------------------------------------------------------------

    def camera_out(self, c: Camera) -> dict[str, Any]:
        """The API form of a camera's settings and state."""
        at, _ = self.store.cursor(f"camera:{c.sid}")
        last = self.store.profiles(c.sid, self.now() - timedelta(days=7), self.now() + timedelta(seconds=1), 1)
        return {
            "name": f"{BASE}cameras/{c.sid}",
            "sid": c.sid,
            **c.body(),
            "version": c.version,
            "updated_by": c.updated_by,
            "updated_at": iso(c.updated_at) if c.updated_at else None,
            "processed_to": iso(at) if at else None,
            "error": (self.cams.errors.get(c.sid, "") if self.cams else ""),
            "latest_profile": None
            if not last
            else {
                "time": iso(last[0].t),
                "height_m": last[0].height_m,
                "volume_m3": last[0].volume_m3,
                "quality": last[0].quality,
            },
        }

    def list_cameras(self, req: Request) -> Any:  # noqa: ANN401
        """The configured cameras, and the still streams that could be."""
        cams = self.store.cameras()
        have = {c.sid for c in cams}
        streams = self.streams()
        return {
            "cameras": [self.camera_out(c) for c in cams],
            "streams": None if streams is None else [{**s, "configured": s["sid"] in have} for s in streams],
        }

    def put_camera(self, req: Request) -> Any:  # noqa: ANN401
        """Create (version 0) or change a camera's settings."""
        b = _obj(req.body)
        sid = req.params["sid"]
        if not isinstance(b.get("version"), int) or isinstance(b.get("version"), bool):
            raise ApiError(400, "version (the version edited, 0 for a new camera) is required")
        try:
            cam = parse_camera(sid, b)
        except CameraInvalid as e:
            raise ApiError(400, str(e)) from e
        vols = self.volcanoes()
        if vols and cam.volcano not in vols:
            raise ApiError(400, f"volcano {cam.volcano} is not configured")
        streams = self.streams()
        if streams is not None and sid not in {s["sid"] for s in streams}:
            raise ApiError(400, "not a still stream the service can read")
        try:
            out = self.store.put_camera(cam, b["version"], req.caller.actor)
        except Conflict as e:
            raise ApiError(409, str(e)) from e
        audit(req.caller.actor, "camera" if b["version"] else "camera-create", sid, out.version, req.caller.via)
        if b["version"] == 0:
            req.status = 201
        return self.camera_out(out)

    def delete_camera(self, req: Request) -> Any:  # noqa: ANN401
        """Stop tracking a camera (?version= the current one); its series stay."""
        try:
            version = int(req.q("version") or "")
        except ValueError as e:
            raise ApiError(400, "version (the current one) is required") from e
        sid = req.params["sid"]
        if self.store.camera(sid) is None:
            raise ApiError(404, "no such camera")
        try:
            self.store.delete_camera(sid, version)
        except Conflict as e:
            raise ApiError(409, str(e)) from e
        audit(req.caller.actor, "camera-delete", sid, version, req.caller.via)
        return Reply(204)

    def _camera(self, sid: str) -> Camera:
        c = self.store.camera(sid)
        if c is None:
            raise ApiError(404, "no such camera")
        return c

    def profiles(self, req: Request) -> Any:  # noqa: ANN401
        """A camera's dome profiles: height, area and volume for each, the volume change since the first in the
        span, and the outline itself for `points` of them evenly spread (all, none, or a count; default 8)."""
        c = self._camera(req.params["sid"])
        start, end = self.span(req, 24 * 7, MAX_SPAN_DAYS)
        rows = self.store.profiles(c.sid, start, end)
        pts = req.q("points") or "8"
        if pts == "all":
            pick = set(range(len(rows)))
        elif pts == "none":
            pick = set()
        else:
            try:
                k = max(0, min(int(pts), 200))
            except ValueError as e:
                raise ApiError(400, "points is all, none or a count") from e
            pick = {round(i * (len(rows) - 1) / max(1, k - 1)) for i in range(k)} if rows and k else set()
        ref = rows[0].volume_m3 if rows else 0.0
        out = []
        for i, p in enumerate(rows):
            o: dict[str, Any] = {
                "time": iso(p.t),
                "height_m": p.height_m,
                "area_m2": p.area_m2,
                "volume_m3": p.volume_m3,
                "volume_change_m3": round(p.volume_m3 - ref, 0),
                "quality": p.quality,
            }
            if i in pick:
                o["x_m"], o["h_m"] = p.x_m, p.h_m
            out.append(o)
        return {
            "sid": c.sid,
            "from": iso(start),
            "to": iso(end),
            "reference": out[0]["time"] if out else None,
            "profiles": out,
        }

    def camera_detections(self, req: Request) -> Any:  # noqa: ANN401
        """A camera's rockfall and incandescence detections, oldest first."""
        c = self._camera(req.params["sid"])
        start, end = self.span(req, 24, MAX_SPAN_DAYS)
        return {"detections": [camera_detection_out(d) for d in self.store.camera_detections(start, end, c.sid)]}

    def counts(self, req: Request) -> Any:  # noqa: ANN401
        """Per hour: stills with rockfall, with incandescence, rockfalls linked to a seismic event, and the seismic
        rockfall count (events of the volcano's rockfall type; null when the catalogue could not be read)."""
        c = self._camera(req.params["sid"])
        end = parse_time(req.q("to"), "to", self.now())
        end = datetime.fromtimestamp(math.ceil(end.timestamp() / 3600) * 3600, UTC)
        start = parse_time(req.q("from"), "from", end - timedelta(hours=48))
        start = datetime.fromtimestamp(math.floor(start.timestamp() / 3600) * 3600, UTC)
        if start >= end or end - start > timedelta(days=31):
            raise ApiError(400, "from must be before to, at most 31 days")
        n = int((end - start).total_seconds() // 3600)
        rock, inc, linked = [0] * n, [0] * n, [0] * n
        seen: set[tuple[str, int, datetime]] = set()
        for d in self.store.camera_detections(start, end, c.sid):
            i = int((d.t - start).total_seconds() // 3600)
            key = (d.kind, i, d.t)
            if key in seen:
                continue
            seen.add(key)
            if d.kind == "rockfall":
                rock[i] += 1
                linked[i] += 1 if d.event_id else 0
            else:
                inc[i] += 1
        mapping = ((self.volcanoes().get(c.volcano) or {}).get("classification") or {}).get("mapping") or {}
        rtype = str(mapping.get("rockfall") or "ROCKFALL")
        times = self.seismic(c.volcano, rtype, start, end)
        seis = None
        if times is not None:
            seis = [0] * n
            for t in times:
                i = int((t - start).total_seconds() // 3600)
                if 0 <= i < n:
                    seis[i] += 1
        return {
            "sid": c.sid,
            "bin_s": 3600,
            "t": [_ms(start + timedelta(hours=i)) for i in range(n)],
            "rockfall": rock,
            "incandescence": inc,
            "linked": linked,
            "seismic": seis,
            "seismic_type": rtype,
        }

    # --- settings -------------------------------------------------------------------------------

    def settings_list(self, req: Request) -> Any:  # noqa: ANN401
        """Every volcano's current arrays document."""
        return {"scopes": [e.out() for _, e in sorted(self.settings.current().items())]}

    def settings_get(self, req: Request) -> Any:  # noqa: ANN401
        """One volcano's current document."""
        e = self.settings.current().get(req.params["scope"])
        if e is None:
            raise ApiError(404, "no such scope")
        return e.out()

    def settings_history(self, req: Request) -> Any:  # noqa: ANN401
        """A volcano's versions, newest first."""
        return {"versions": [e.out() for e in self.settings.history(req.params["scope"])]}

    def _others(self) -> dict[str, dict[str, Any]]:
        return {k: e.doc for k, e in self.settings.current().items() if e.doc is not None}

    def _write(
        self, changes: list[tuple[str, int, dict[str, Any] | None]], req: Request, note: str, action: str
    ) -> list[Any]:
        try:
            out = self.settings.write(changes, req.caller.actor, note)
        except SettingsConflict as e:
            raise ApiError(409, str(e)) from e
        for x in out:
            audit(req.caller.actor, action, x.scope, x.version, req.caller.via)
        return out

    def _checked(self, scope: str, doc: Any) -> dict[str, Any]:  # noqa: ANN401
        try:
            v = validate(scope, doc)
            check_unique(scope, v, self._others())
        except Invalid as e:
            raise ApiError(400, str(e)) from e
        return v

    def settings_put(self, req: Request) -> Any:  # noqa: ANN401
        """Write a volcano's next version: {version, doc, note}; a null doc removes the volcano."""
        b = _obj(req.body)
        scope = req.params["scope"]
        doc = None if b.get("doc") is None else self._checked(scope, b.get("doc"))
        if not isinstance(b.get("version"), int) or isinstance(b.get("version"), bool):
            raise ApiError(400, "version (the version edited, 0 for a new volcano) is required")
        return self._write([(scope, b["version"], doc)], req, str(b.get("note") or "")[:500], "put")[0].out()

    def settings_rollback(self, req: Request) -> Any:  # noqa: ANN401
        """Write an earlier version again: {to, version}."""
        b = _obj(req.body)
        scope = req.params["scope"]
        old = next((e for e in self.settings.history(scope) if e.version == b.get("to")), None)
        if old is None or not isinstance(b.get("version"), int):
            raise ApiError(400, "to (an existing version) and version (the current one) are required")
        doc = None if old.doc is None else self._checked(scope, old.doc)
        return self._write([(scope, b["version"], doc)], req, f"rollback to version {old.version}", "rollback")[0].out()

    def settings_export(self, req: Request) -> Any:  # noqa: ANN401
        """Every document, as a file to keep or import elsewhere."""
        return {
            "kind": KIND,
            "exported_at": iso(self.now()),
            "scopes": {k: e.doc for k, e in sorted(self.settings.current().items())},
        }

    def settings_import(self, req: Request) -> Any:  # noqa: ANN401
        """Read an export: every scope it holds becomes a new version (dry_run=true only reports the diff)."""
        b = _obj(req.body)
        if b.get("kind") != KIND:
            raise ApiError(400, f"not a {KIND} export")
        cur = self.settings.current()
        docs: dict[str, dict[str, Any]] = {}
        try:
            for k, v in (b.get("scopes") or {}).items():
                docs[k] = validate(k, v)
            merged = {**self._others(), **docs}
            for k, v in docs.items():
                check_unique(k, v, merged)
        except Invalid as e:
            raise ApiError(400, str(e)) from e
        scopes: list[dict[str, Any]] = []
        changes: list[tuple[str, int, dict[str, Any] | None]] = []
        for k, v in sorted(docs.items()):
            old = cur.get(k)
            d = diff(old.doc if old else None, v) if old else []
            status = "added" if old is None else "changed" if d else "unchanged"
            scopes.append({"scope": k, "status": status, "version": old.version if old else 0, "changes": d})
            if status != "unchanged":
                changes.append((k, old.version if old else 0, v))
        dry = req.q("dry_run") == "true"
        if changes and not dry:
            self._write(changes, req, "import", "import")
        return {"applied": bool(changes) and not dry, "scopes": scopes}
