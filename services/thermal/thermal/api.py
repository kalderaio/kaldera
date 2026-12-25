"""The HTTP API of contracts/openapi/thermal.yaml: routes, the permission each needs, and the rules."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any
from urllib.parse import unquote

from . import alarms, firms, insar
from .authz import Caller
from .cameras import Camera, World
from .hotspots import Fetcher, import_csv, import_out
from .insar import Grids, InsarError
from .objstore import NotFound, ObjectError, Objects
from .settings import CAMERA, FRAME_ROI, VOLCANO, Conflict, Entry, Invalid, audit, camera_tuning, diff, validate
from .store import Dataset, Epoch, Sample, Store

READ = "thermal.data.read"
CAMERAS_UPDATE = "thermal.cameras.update"
SETTINGS_UPDATE = "thermal.settings.update"
HOTSPOTS_IMPORT = "thermal.hotspots.import"
INSAR_IMPORT = "thermal.insar.import"
BASE = "//thermal.kaldera.io/"
MAX_POINTS = 1500
SPARK_POINTS = 96


class ApiError(Exception):
    """An error with its HTTP status."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass
class Request:
    """What a handler sees: raw holds the bytes of an upload route's body."""

    query: dict[str, list[str]]
    params: dict[str, str]
    body: Any
    caller: Caller
    raw: bytes = b""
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


def iso(t: datetime | None) -> str | None:
    """RFC 3339 in UTC with Z."""
    return t.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if t else None


def parse_time(s: str | None, name: str, default: datetime) -> datetime:
    """An RFC 3339 time; 400 when malformed."""
    if not s:
        return default
    try:
        t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError as e:
        raise ApiError(400, f"{name} must be an RFC 3339 time") from e
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def _float(s: str | None, name: str, lo: float, hi: float) -> float | None:
    if s in (None, ""):
        return None
    try:
        v = float(s)
    except ValueError as e:
        raise ApiError(400, f"{name} must be a number") from e
    if not lo <= v <= hi:
        raise ApiError(400, f"{name} must be between {lo:g} and {hi:g}")
    return v


def _lonlat(s: str | None, name: str) -> tuple[float, float]:
    try:
        lon, lat = (float(x) for x in (s or "").split(","))
    except ValueError as e:
        raise ApiError(400, f"{name} is lon,lat") from e
    if not (-180 <= lon <= 360 and -90 <= lat <= 90):
        raise ApiError(400, f"{name} is out of range")
    return lon, lat


def _obj(b: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(b, dict):
        raise ApiError(400, "the body must be a JSON object")
    return b


def sample_out(s: Sample) -> dict[str, Any]:
    """The API form of a sample."""
    return {
        "at": iso(s.at),
        "max_c": round(s.max_c, 2),
        "mean_c": round(s.mean_c, 2),
        "p95_c": round(s.p95_c, 2),
        "baseline_c": s.baseline_c,
        "spread_c": s.spread_c,
        "z": s.z,
        "anomalous": s.anomalous,
        "frame_sha256": s.frame_sha256,
    }


def thin(samples: list[Sample], metric: str, limit: int) -> list[Sample]:
    """At most limit samples: in each time bucket the hottest, or the first anomalous one."""
    if len(samples) <= limit:
        return samples
    t0, t1 = samples[0].at.timestamp(), samples[-1].at.timestamp()
    width = (t1 - t0) / limit or 1.0
    buckets: dict[int, Sample] = {}
    for s in samples:
        b = min(limit - 1, int((s.at.timestamp() - t0) / width))
        cur = buckets.get(b)
        if (
            cur is None
            or (s.anomalous and not cur.anomalous)
            or (s.anomalous == cur.anomalous and s.metric(metric) > cur.metric(metric))
        ):
            buckets[b] = s
    return [buckets[k] for k in sorted(buckets)]


def dataset_out(d: Dataset, epochs: list[Epoch]) -> dict[str, Any]:
    """The API form of an InSAR dataset."""
    return {
        "name": f"{BASE}insar/{d.id}",
        "id": d.id,
        "volcano_id": d.volcano,
        "title": d.title,
        "kind": d.kind,
        "unit": d.unit,
        "direction": d.direction,
        "heading_deg": d.heading_deg,
        "incidence_deg": d.incidence_deg,
        "bbox": [d.west, d.south, d.east, d.north],
        "width": d.width,
        "height": d.height,
        "grid_width": d.grid_width,
        "grid_height": d.grid_height,
        "notes": d.notes,
        "filename": d.filename,
        "created_by": d.created_by,
        "created_at": iso(d.created_at),
        "epochs": [
            {
                "idx": e.idx,
                "primary_date": e.primary_date.isoformat() if e.primary_date else None,
                "date": e.date.isoformat(),
                "min": e.min,
                "max": e.max,
                "p02": e.p02,
                "p98": e.p98,
                "valid": e.valid,
            }
            for e in epochs
        ],
    }


class Api:
    """Route table and handlers."""

    def __init__(
        self,
        store: Store,
        world: World,
        objects: Objects,
        fetcher: Fetcher | None = None,
        now: Callable[[], datetime] | None = None,
    ) -> None:
        self.store, self.world, self.objects, self.fetcher = store, world, objects, fetcher
        self.grids = Grids(objects)
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.routes: list[tuple[str, re.Pattern[str], str, Handler, bool]] = []
        r = self.route
        r("GET", "/v1/overview", READ, self.overview)
        r("GET", "/v1/volcanoes", READ, self.volcanoes)
        r("GET", "/v1/volcanoes/{id}/settings", READ, self.volcano_settings)
        r("PUT", "/v1/volcanoes/{id}/settings", SETTINGS_UPDATE, self.put_volcano_settings)
        r("GET", "/v1/volcanoes/{id}/settings/history", READ, self.volcano_settings_history)
        r("GET", "/v1/cameras", READ, self.cameras)
        r("GET", "/v1/cameras/{sid}", READ, self.camera)
        r("GET", "/v1/cameras/{sid}/series", READ, self.series)
        r("GET", "/v1/cameras/{sid}/frames", READ, self.frames)
        r("GET", "/v1/cameras/{sid}/settings", READ, self.camera_settings)
        r("PUT", "/v1/cameras/{sid}/settings", CAMERAS_UPDATE, self.put_camera_settings)
        r("GET", "/v1/cameras/{sid}/settings/history", READ, self.camera_settings_history)
        r("GET", "/v1/hotspots", READ, self.hotspots)
        r("GET", "/v1/hotspots/vrp", READ, self.vrp)
        r("GET", "/v1/hotspots/imports", READ, self.imports)
        r("POST", "/v1/hotspots/import", HOTSPOTS_IMPORT, self.import_hotspots, raw=True)
        r("GET", "/v1/insar/datasets", READ, self.datasets)
        r("POST", "/v1/insar/import", INSAR_IMPORT, self.import_insar, raw=True)
        r("GET", "/v1/insar/datasets/{id}", READ, self.dataset)
        r("DELETE", "/v1/insar/datasets/{id}", INSAR_IMPORT, self.delete_dataset)
        r("GET", "/v1/insar/datasets/{id}/epochs/{idx}/grid", READ, self.grid)
        r("GET", "/v1/insar/datasets/{id}/profile", READ, self.profile)
        r("GET", "/v1/insar/datasets/{id}/point", READ, self.point)
        r("GET", "/v1/alarms", READ, self.alarms)

    def route(self, method: str, pattern: str, permission: str, handler: Handler, raw: bool = False) -> None:
        """Add a route; {name} matches one path segment."""
        rx = re.compile("^" + re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", pattern) + "$")
        self.routes.append((method, rx, permission, handler, raw))

    def match(self, method: str, path: str) -> tuple[str, Handler, dict[str, str], bool] | str | None:
        """Permission, handler, path parameters and whether the body is raw; "method" for 405; None for 404."""
        seen = False
        for m, rx, perm, h, raw in self.routes:
            g = rx.match(path)
            if g:
                if m == method:
                    return perm, h, {k: unquote(v) for k, v in g.groupdict().items()}, raw
                seen = True
        return "method" if seen else None

    def refresh(self) -> None:
        """Nothing to bring up to date per request."""

    # --- helpers ---------------------------------------------------------------------------------

    def _volcano(self, req: Request, required: bool = True) -> str | None:
        vid = req.q("volcano") or None
        vols, _ = self.world.snapshot()
        if vid is None:
            if required:
                raise ApiError(400, "volcano is required")
            return None
        if vid not in vols:
            raise ApiError(404, f"unknown volcano {vid}")
        return vid

    def _camera(self, sid: str) -> Camera:
        _, cams = self.world.snapshot()
        if sid not in cams:
            raise ApiError(404, f"no thermal camera {sid}")
        return cams[sid]

    def _window(self, req: Request, hours: float) -> tuple[datetime, datetime]:
        end = parse_time(req.q("to"), "to", self.now())
        start = parse_time(req.q("from"), "from", end - timedelta(hours=hours))
        if start >= end:
            raise ApiError(400, "from must be before to")
        if end - start > timedelta(days=400):
            raise ApiError(400, "at most 400 days at a time")
        return start, end

    def _camera_out(self, cam: Camera, spark_hours: float = 24.0) -> dict[str, Any]:
        tune = self.world.camera_tuning(cam.sid)
        entry = self.store.settings_current(CAMERA).get(cam.sid)
        latest = self.store.latest_samples(cam.sid)
        now = self.now()
        recent = self.store.samples(cam.sid, None, now - timedelta(hours=spark_hours), now + timedelta(minutes=1))
        rois = []
        for roi in (tune.roi(FRAME_ROI), *tune.rois):
            assert roi is not None
            mine = [s for s in recent if s.roi == roi.id]
            spark = thin(mine, roi.metric, SPARK_POINTS)
            s = latest.get(roi.id)
            rois.append(
                {
                    "id": roi.id,
                    "label": roi.label,
                    "kind": roi.kind,
                    "polygon": [list(p) for p in roi.polygon],
                    "metric": roi.metric,
                    "threshold_c": roi.threshold_c,
                    "latest": sample_out(s) if s else None,
                    "spark": [[iso(x.at), round(x.metric(roi.metric), 2)] for x in spark],
                }
            )
        frames = self.store.frames(cam.sid, now - timedelta(days=30), now + timedelta(minutes=1), 1)
        f = frames[0] if frames else None
        return {
            "sid": cam.sid,
            "station": cam.station,
            "sensor": cam.sensor,
            "format": cam.format,
            "segment_seconds": cam.segment_seconds,
            "volcano_id": cam.volcano,
            "label": tune.label or cam.sensor or cam.sid,
            "enabled": tune.enabled,
            "input": tune.input,
            "settings_version": entry.version if entry else 0,
            "latest_frame": (
                {
                    "sha256": f.sha256,
                    "at": iso(f.at),
                    "status": f.status,
                    "source": f.source,
                    "t_min": f.t_min,
                    "t_max": f.t_max,
                    "error": f.error,
                }
                if f
                else None
            ),
            "rois": rois,
        }

    def _settings_get(self, kind: str, scope: str) -> dict[str, Any]:
        e = self.store.settings_current(kind).get(scope)
        if e is None:
            return {
                "kind": kind,
                "scope": scope,
                "version": 0,
                "doc": None,
                "updated_by": None,
                "updated_at": None,
                "note": "",
            }
        return e.out()

    def _settings_put(self, kind: str, scope: str, req: Request) -> dict[str, Any]:
        b = _obj(req.body)
        version = b.get("version")
        if not isinstance(version, int) or isinstance(version, bool) or version < 0:
            raise ApiError(400, "version is the version this change is made on (0 for the first)")
        note = b.get("note") or ""
        if not isinstance(note, str) or len(note) > 500:
            raise ApiError(400, "note is text of at most 500 characters")
        doc = b.get("doc")
        try:
            clean = validate(kind, scope, doc) if doc is not None else None
        except Invalid as err:
            raise ApiError(400, str(err)) from err
        old = self.store.settings_current(kind).get(scope)
        try:
            entry: Entry = self.store.settings_write(kind, scope, version, clean, req.caller.actor, note)
        except Conflict as c:
            raise ApiError(409, str(c)) from c
        audit(req.caller.actor, "update" if clean is not None else "remove", kind, scope, entry.version)
        return {**entry.out(), "changes": diff(old.doc if old else None, clean)}

    def _history(self, kind: str, scope: str) -> dict[str, Any]:
        return {"versions": [e.out() for e in self.store.settings_history(kind, scope)]}

    # --- overview and volcanoes ------------------------------------------------------------------

    def overview(self, req: Request) -> Any:  # noqa: ANN401
        """One volcano at a glance: its cameras with ROI temperatures, recent hotspots and standing alarms."""
        vid = self._volcano(req)
        _, cams = self.world.snapshot()
        now = self.now()
        vt = self.world.volcano_tuning(vid)
        hs = self.store.hotspots(vid or "", now - timedelta(days=7), now + timedelta(minutes=1))
        passes = firms.overpasses(hs)
        day = [p for p in passes if p["at"] >= now - timedelta(hours=24)]
        return {
            "volcano_id": vid,
            "cameras": [self._camera_out(c) for c in sorted(cams.values(), key=lambda c: c.sid) if c.volcano == vid],
            "hotspots": {
                "radius_km": vt.radius_km,
                "count_24h": sum(p["pixels"] for p in day),
                "count_7d": len(hs),
                "last_at": iso(hs[-1].acquired_at) if hs else None,
                "peak_vrp_24h_mw": max((p["vrp_mw"] or 0.0 for p in day), default=None),
                "peak_vrp_7d_mw": max((p["vrp_mw"] or 0.0 for p in passes), default=None),
            },
            "insar_datasets": len(self.store.datasets(vid)),
            "alarms": alarms.current(self.store, self.world, now, vid),
        }

    def volcanoes(self, req: Request) -> Any:  # noqa: ANN401
        """The registry's volcanoes with their tuning."""
        vols, cams = self.world.snapshot()
        docs = self.store.settings_current(VOLCANO)
        out = []
        for vid, v in sorted(vols.items()):
            t = self.world.volcano_tuning(vid)
            out.append(
                {
                    "id": vid,
                    "display_name": v.name,
                    "lon": v.lon,
                    "lat": v.lat,
                    "cameras": sum(1 for c in cams.values() if c.volcano == vid),
                    "settings_version": docs[vid].version if vid in docs else 0,
                    "tuning": {
                        "radius_km": t.radius_km,
                        "min_confidence": t.min_confidence,
                        "alarm": {
                            "enabled": t.alarm.enabled,
                            "new_within_h": t.alarm.new_within_h,
                            "warning_vrp_mw": t.alarm.warning_vrp_mw,
                        },
                        "baseline_h": t.baseline_h,
                        "anomaly_z": t.anomaly_z,
                        "min_baseline": t.min_baseline,
                        "stale_after_min": t.stale_after_min,
                    },
                }
            )
        return {"volcanoes": out}

    def _known_volcano(self, vid: str) -> str:
        vols, _ = self.world.snapshot()
        if vid not in vols:
            raise ApiError(404, f"unknown volcano {vid}")
        return vid

    def volcano_settings(self, req: Request) -> Any:  # noqa: ANN401
        """A volcano's document."""
        return self._settings_get(VOLCANO, self._known_volcano(req.params["id"]))

    def put_volcano_settings(self, req: Request) -> Any:  # noqa: ANN401
        """Change a volcano's document."""
        return self._settings_put(VOLCANO, self._known_volcano(req.params["id"]), req)

    def volcano_settings_history(self, req: Request) -> Any:  # noqa: ANN401
        """A volcano's versions."""
        return self._history(VOLCANO, self._known_volcano(req.params["id"]))

    # --- cameras ---------------------------------------------------------------------------------

    def cameras(self, req: Request) -> Any:  # noqa: ANN401
        """The thermal cameras, of one volcano or all."""
        vid = self._volcano(req, required=False)
        _, cams = self.world.snapshot()
        return {
            "cameras": [
                self._camera_out(c)
                for c in sorted(cams.values(), key=lambda c: c.sid)
                if vid is None or c.volcano == vid
            ]
        }

    def camera(self, req: Request) -> Any:  # noqa: ANN401
        """One camera with its ROIs and their latest temperatures."""
        return self._camera_out(self._camera(req.params["sid"]))

    def series(self, req: Request) -> Any:  # noqa: ANN401
        """ROI temperatures over a window (24 h by default), thinned to at most 1500 points per ROI."""
        cam = self._camera(req.params["sid"])
        start, end = self._window(req, 24)
        tune = self.world.camera_tuning(cam.sid)
        want = req.q("roi")
        rois = [r for r in (tune.roi(FRAME_ROI), *tune.rois) if r is not None and (want is None or r.id == want)]
        if want and not rois:
            raise ApiError(404, f"no ROI {want}")
        samples = self.store.samples(cam.sid, want, start, end)
        out = []
        for roi in rois:
            mine = [s for s in samples if s.roi == roi.id]
            out.append(
                {
                    "roi": roi.id,
                    "label": roi.label,
                    "metric": roi.metric,
                    "threshold_c": roi.threshold_c,
                    "count": len(mine),
                    "anomalies": sum(1 for s in mine if s.anomalous),
                    "samples": [sample_out(s) for s in thin(mine, roi.metric, MAX_POINTS)],
                }
            )
        return {"sid": cam.sid, "from": iso(start), "to": iso(end), "series": out}

    def frames(self, req: Request) -> Any:  # noqa: ANN401
        """Frames the service looked at, newest first."""
        cam = self._camera(req.params["sid"])
        start, end = self._window(req, 24)
        limit = int(_float(req.q("limit"), "limit", 1, 2000) or 200)
        return {
            "frames": [
                {
                    "sha256": f.sha256,
                    "at": iso(f.at),
                    "status": f.status,
                    "source": f.source,
                    "t_min": f.t_min,
                    "t_max": f.t_max,
                    "error": f.error,
                }
                for f in self.store.frames(cam.sid, start, end, limit)
            ]
        }

    def camera_settings(self, req: Request) -> Any:  # noqa: ANN401
        """A camera's document, and the tuning it gives."""
        cam = self._camera(req.params["sid"])
        out = self._settings_get(CAMERA, cam.sid)
        t = camera_tuning(cam.sid, out["doc"])
        out["effective"] = {
            "enabled": t.enabled,
            "input": t.input,
            "palette": t.palette,
            "span_c": list(t.span_c) if t.span_c else None,
            "scale": t.scale,
            "offset": t.offset,
        }
        return out

    def put_camera_settings(self, req: Request) -> Any:  # noqa: ANN401
        """Change a camera's document (its ROIs among it)."""
        cam = self._camera(req.params["sid"])
        out = self._settings_put(CAMERA, cam.sid, req)
        self.world.refresh_camera(cam.sid, out["doc"])
        return out

    def camera_settings_history(self, req: Request) -> Any:  # noqa: ANN401
        """A camera's versions."""
        return self._history(CAMERA, self._camera(req.params["sid"]).sid)

    # --- hotspots --------------------------------------------------------------------------------

    def hotspots(self, req: Request) -> Any:  # noqa: ANN401
        """Hotspots near a volcano over a window (30 days by default)."""
        vid = self._volcano(req) or ""
        start, end = self._window(req, 24 * 30)
        vols, _ = self.world.snapshot()
        v, t = vols[vid], self.world.volcano_tuning(vid)
        return {
            "volcano": {"id": vid, "display_name": v.name, "lon": v.lon, "lat": v.lat, "radius_km": t.radius_km},
            "hotspots": [
                {
                    "name": f"{BASE}hotspots/{h.id}",
                    "id": h.id,
                    "source": h.source,
                    "satellite": h.satellite,
                    "acquired_at": iso(h.acquired_at),
                    "lat": h.lat,
                    "lon": h.lon,
                    "distance_km": h.distance_km,
                    "brightness_k": h.brightness_k,
                    "frp_mw": h.frp_mw,
                    "confidence": h.confidence,
                    "daynight": h.daynight,
                }
                for h in self.store.hotspots(vid, start, end)
            ],
        }

    def vrp(self, req: Request) -> Any:  # noqa: ANN401
        """Volcanic radiative power per overpass and per day, with the radiated energy."""
        vid = self._volcano(req) or ""
        start, end = self._window(req, 24 * 90)
        passes = firms.overpasses(self.store.hotspots(vid, start, end))
        return {
            "volcano_id": vid,
            "from": iso(start),
            "to": iso(end),
            "overpasses": [{**p, "at": iso(p["at"])} for p in passes],
            "daily": firms.daily(passes, start, end),
        }

    def imports(self, req: Request) -> Any:  # noqa: ANN401
        """The latest hotspot imports, and the online fetcher's state."""
        return {
            "imports": [import_out(r) for r in self.store.imports()],
            "fetcher": {"enabled": self.fetcher is not None, "last": self.fetcher.last if self.fetcher else None},
        }

    def import_hotspots(self, req: Request) -> Any:  # noqa: ANN401
        """Import a FIRMS CSV (the body); dry_run=true reports without storing."""
        if not req.raw.strip():
            raise ApiError(400, "send the FIRMS CSV as the request body")
        try:
            text = req.raw.decode("utf-8-sig")
        except UnicodeDecodeError as e:
            raise ApiError(400, "the file is not UTF-8 text") from e
        out = import_csv(
            self.store,
            self.world,
            text,
            req.q("filename") or "upload.csv",
            "file",
            req.caller.actor,
            req.q("dry_run") == "true",
        )
        if out["rows"] == 0 and out["errors"]:
            raise ApiError(400, out["errors"][0])
        req.status = 200 if out["dry_run"] else 201
        return out

    # --- InSAR -----------------------------------------------------------------------------------

    def _dataset(self, did: str) -> Dataset:
        d = self.store.dataset(did)
        if d is None:
            raise ApiError(404, f"no InSAR dataset {did}")
        return d

    def datasets(self, req: Request) -> Any:  # noqa: ANN401
        """InSAR datasets, of one volcano or all."""
        vid = self._volcano(req, required=False)
        return {"datasets": [dataset_out(d, self.store.epochs(d.id)) for d in self.store.datasets(vid)]}

    def dataset(self, req: Request) -> Any:  # noqa: ANN401
        """One dataset with its epochs."""
        d = self._dataset(req.params["id"])
        return dataset_out(d, self.store.epochs(d.id))

    def delete_dataset(self, req: Request) -> Any:  # noqa: ANN401
        """Remove a dataset, its rasters and grids."""
        d = self._dataset(req.params["id"])
        for e in self.store.epochs(d.id):
            for key in (e.raster_key, e.grid_key):
                try:
                    self.objects.delete(key)
                except ObjectError as err:
                    raise ApiError(503, f"object storage: {err}") from err
        self.store.delete_dataset(d.id)
        audit(req.caller.actor, "delete", "insar", d.id, 0)
        return Reply(204)

    def import_insar(self, req: Request) -> Any:  # noqa: ANN401
        """Import a GeoTIFF, or a ZIP of GeoTIFFs on one grid, as a dataset."""
        if not req.raw:
            raise ApiError(400, "send the GeoTIFF or ZIP as the request body")
        vid = self._volcano(req) or ""
        kind = req.q("kind") or "displacement"
        unit = req.q("unit") if req.q("unit") is not None else ("rad" if kind == "interferogram" else "mm")
        direction = req.q("direction") or ""
        if kind not in insar.KINDS:
            raise ApiError(400, f"kind is one of {', '.join(insar.KINDS)}")
        if unit not in insar.UNITS:
            raise ApiError(400, f"unit is one of {', '.join(u for u in insar.UNITS if u)}")
        if direction not in insar.DIRECTIONS:
            raise ApiError(400, "direction is ascending or descending")
        title = (req.q("title") or "").strip()
        notes = (req.q("notes") or "").strip()
        if len(title) > 120 or len(notes) > 1000:
            raise ApiError(400, "title is at most 120 characters and notes at most 1000")
        when: date | None = None
        if req.q("date"):
            try:
                when = date.fromisoformat(req.q("date") or "")
            except ValueError as e:
                raise ApiError(400, "date is YYYY-MM-DD") from e
        meta = {
            "volcano": vid,
            "title": title,
            "kind": kind,
            "unit": unit,
            "direction": direction,
            "heading_deg": _float(req.q("heading_deg"), "heading_deg", -360, 360),
            "incidence_deg": _float(req.q("incidence_deg"), "incidence_deg", 0, 90),
            "date": when,
            "notes": notes,
        }
        try:
            ds, epochs = insar.import_files(
                self.store, self.objects, req.q("filename") or "upload.tif", req.raw, meta, req.caller.actor
            )
        except InsarError as e:
            raise ApiError(400, str(e)) from e
        except ObjectError as e:
            raise ApiError(503, f"object storage: {e}") from e
        audit(req.caller.actor, "import", "insar", ds.id, len(epochs))
        req.status = 201
        return dataset_out(ds, epochs)

    def _grids(self, d: Dataset, epochs: list[Epoch]) -> list[Any]:
        try:
            return [self.grids.get(d, e) for e in epochs]
        except NotFound as e:
            raise ApiError(404, f"raster missing from object storage: {e}") from e
        except ObjectError as e:
            raise ApiError(503, f"object storage: {e}") from e

    def grid(self, req: Request) -> Any:  # noqa: ANN401
        """One epoch's reduced grid, row by row from the north-west corner."""
        d = self._dataset(req.params["id"])
        try:
            idx = int(req.params["idx"])
        except ValueError as err:
            raise ApiError(400, "idx is a number") from err
        ep = next((x for x in self.store.epochs(d.id) if x.idx == idx), None)
        if ep is None:
            raise ApiError(404, f"no epoch {idx}")
        g = self._grids(d, [ep])[0]
        return {
            "width": d.grid_width,
            "height": d.grid_height,
            "bbox": [d.west, d.south, d.east, d.north],
            "unit": d.unit,
            "values": insar.grid_out(g),
        }

    def profile(self, req: Request) -> Any:  # noqa: ANN401
        """Every epoch's values along a line (from=lon,lat&to=lon,lat, n points)."""
        d = self._dataset(req.params["id"])
        a, b = _lonlat(req.q("from"), "from"), _lonlat(req.q("to"), "to")
        n = int(_float(req.q("n"), "n", 2, 1000) or 120)
        epochs = self.store.epochs(d.id)
        out = insar.profile(d, self._grids(d, epochs), a, b, n)
        return {**out, "dates": [e.date.isoformat() for e in epochs], "unit": d.unit}

    def point(self, req: Request) -> Any:  # noqa: ANN401
        """The value at a position in every epoch (median of the 3 × 3 cells around it)."""
        d = self._dataset(req.params["id"])
        lon = _float(req.q("lon"), "lon", -180, 360)
        lat = _float(req.q("lat"), "lat", -90, 90)
        if lon is None or lat is None:
            raise ApiError(400, "lon and lat are required")
        rc = insar.cell(d, lon, lat)
        epochs = self.store.epochs(d.id)
        grids = self._grids(d, epochs) if rc else []
        return {
            "lon": lon,
            "lat": lat,
            "inside": rc is not None,
            "unit": d.unit,
            "points": [
                {
                    "date": e.date.isoformat(),
                    "primary_date": e.primary_date.isoformat() if e.primary_date else None,
                    "value": insar.value_at(g, rc),
                }
                for e, g in zip(epochs, grids, strict=False)
            ],
        }

    # --- alarms ----------------------------------------------------------------------------------

    def alarms(self, req: Request) -> Any:  # noqa: ANN401
        """The alarms standing now, and the recorded onsets and ends."""
        vid = self._volcano(req, required=False)
        return {
            "alarms": alarms.current(self.store, self.world, self.now(), vid),
            "history": alarms.history_out(self.store, vid),
        }
