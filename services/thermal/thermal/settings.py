"""Per-volcano and per-camera settings: versioned documents in the service's own database.

A volcano document (scope: the volcano id) tunes satellite hotspots (search radius, confidence, the new-anomaly
alarm) and the camera defaults (baseline window, anomaly threshold). A camera document (scope: the camera's stream
id) says how its frames give temperatures and holds its regions of interest, drawn on the image in fractions of its
width and height. Every change is a new version with who, when and why; a NULL document removes the scope.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

LOG = logging.getLogger("thermal.settings")
VOLCANO, CAMERA = "volcano", "camera"
KINDS = (VOLCANO, CAMERA)
ROI_KINDS = ("dome", "crater", "lava_front", "vent", "fumarole", "other")
METRICS = ("max", "p95", "mean")
PALETTES = ("ironbow", "white_hot", "black_hot")
INPUTS = ("auto", "radiometric", "palette")
CONFIDENCE = ("low", "nominal", "high")
_VOLCANO_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_SID = re.compile(r"^[A-Za-z0-9:_.-]{1,128}$")
_ROI_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
FRAME_ROI = "frame"


class Invalid(ValueError):
    """A document that does not validate (400)."""


class Conflict(Exception):
    """A change made on top of a version that is no longer current (409)."""


@dataclass(frozen=True)
class Entry:
    """One version of one scope's document."""

    kind: str
    scope: str
    version: int
    doc: dict[str, Any] | None
    updated_by: str
    updated_at: datetime
    note: str = ""

    def out(self) -> dict[str, Any]:
        """The API form."""
        return {
            "kind": self.kind,
            "scope": self.scope,
            "version": self.version,
            "doc": self.doc,
            "updated_by": self.updated_by,
            "updated_at": self.updated_at.isoformat().replace("+00:00", "Z"),
            "note": self.note,
        }


@dataclass(frozen=True)
class HotspotAlarm:
    """When a satellite hotspot near the volcano raises an alarm."""

    enabled: bool = True
    new_within_h: float = 24.0
    warning_vrp_mw: float = 50.0


@dataclass(frozen=True)
class VolcanoTuning:
    """One volcano's settings with defaults filled in."""

    volcano: str
    radius_km: float = 10.0
    min_confidence: str = "nominal"
    alarm: HotspotAlarm = field(default_factory=HotspotAlarm)
    baseline_h: float = 72.0
    anomaly_z: float = 4.0
    min_baseline: int = 12
    stale_after_min: float = 60.0


@dataclass(frozen=True)
class Roi:
    """A region of interest on a camera's image: a polygon in fractions of width and height (0..1)."""

    id: str
    label: str
    kind: str
    polygon: tuple[tuple[float, float], ...]
    metric: str = "p95"
    threshold_c: float | None = None


@dataclass(frozen=True)
class CameraTuning:
    """One camera's settings with defaults filled in."""

    sid: str
    enabled: bool = True
    volcano: str | None = None
    label: str = ""
    input: str = "auto"
    palette: str = "ironbow"
    span_c: tuple[float, float] | None = None
    scale: float = 0.01
    offset: float = -273.15
    baseline_h: float | None = None
    anomaly_z: float | None = None
    rois: tuple[Roi, ...] = ()

    def roi(self, rid: str) -> Roi | None:
        """The ROI by id; "frame" is the whole image."""
        if rid == FRAME_ROI:
            return Roi(FRAME_ROI, "", "other", ((0, 0), (1, 0), (1, 1), (0, 1)), "max")
        return next((r for r in self.rois if r.id == rid), None)


def _num(v: Any, name: str, lo: float, hi: float) -> float:  # noqa: ANN401
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise Invalid(f"{name} must be a number")
    if not lo <= float(v) <= hi:
        raise Invalid(f"{name} must be between {lo:g} and {hi:g}")
    return float(v)


def _keys(d: Any, allowed: set[str], where: str) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(d, dict):
        raise Invalid(f"{where} must be an object")
    unknown = set(d) - allowed
    if unknown:
        raise Invalid(f"{where}: unknown fields: {', '.join(sorted(unknown))}")
    return d


def _canonical(doc: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = json.loads(json.dumps(doc, sort_keys=True))
    return out


def validate_volcano(scope: str, doc: Any) -> dict[str, Any]:  # noqa: ANN401
    """A volcano document checked and normalised; Invalid otherwise."""
    if not _VOLCANO_ID.match(scope):
        raise Invalid(f"{scope!r} is not a volcano id (lower-case letters, digits and dashes)")
    d = _keys(doc, {"hotspots", "cameras"}, "the document")
    h = _keys(d.get("hotspots") or {}, {"radius_km", "min_confidence", "alarm"}, "hotspots")
    if "radius_km" in h:
        _num(h["radius_km"], "hotspots.radius_km", 0.5, 100)
    if "min_confidence" in h and h["min_confidence"] not in CONFIDENCE:
        raise Invalid(f"hotspots.min_confidence is one of {', '.join(CONFIDENCE)}")
    a = _keys(h.get("alarm") or {}, {"enabled", "new_within_h", "warning_vrp_mw"}, "hotspots.alarm")
    if "enabled" in a and not isinstance(a["enabled"], bool):
        raise Invalid("hotspots.alarm.enabled must be true or false")
    if "new_within_h" in a:
        _num(a["new_within_h"], "hotspots.alarm.new_within_h", 1, 24 * 14)
    if "warning_vrp_mw" in a:
        _num(a["warning_vrp_mw"], "hotspots.alarm.warning_vrp_mw", 0.1, 1e5)
    c = _keys(d.get("cameras") or {}, {"baseline_h", "anomaly_z", "min_baseline", "stale_after_min"}, "cameras")
    if "baseline_h" in c:
        _num(c["baseline_h"], "cameras.baseline_h", 1, 24 * 60)
    if "anomaly_z" in c:
        _num(c["anomaly_z"], "cameras.anomaly_z", 1, 50)
    if "min_baseline" in c:
        _num(c["min_baseline"], "cameras.min_baseline", 3, 10_000)
    if "stale_after_min" in c:
        _num(c["stale_after_min"], "cameras.stale_after_min", 1, 24 * 60)
    return _canonical(d)


def _polygon(v: Any, where: str) -> list[list[float]]:  # noqa: ANN401
    if not isinstance(v, list) or not 3 <= len(v) <= 64:
        raise Invalid(f"{where}.polygon needs 3 to 64 points")
    out = []
    for p in v:
        if not isinstance(p, list) or len(p) != 2:
            raise Invalid(f"{where}.polygon points are [x, y]")
        out.append([round(_num(p[0], f"{where}.polygon x", 0, 1), 4), round(_num(p[1], f"{where}.polygon y", 0, 1), 4)])
    xs, ys = [p[0] for p in out], [p[1] for p in out]
    if max(xs) - min(xs) < 0.005 or max(ys) - min(ys) < 0.005:
        raise Invalid(f"{where} is too small")
    return out


def validate_camera(scope: str, doc: Any) -> dict[str, Any]:  # noqa: ANN401
    """A camera document checked and normalised; Invalid otherwise."""
    if not _SID.match(scope):
        raise Invalid(f"{scope!r} is not a stream id")
    d = _keys(
        doc,
        {
            "enabled",
            "volcano",
            "label",
            "input",
            "palette",
            "span_c",
            "scale",
            "offset",
            "baseline_h",
            "anomaly_z",
            "rois",
        },
        "the document",
    )
    if "enabled" in d and not isinstance(d["enabled"], bool):
        raise Invalid("enabled must be true or false")
    if d.get("volcano") is not None and not (isinstance(d["volcano"], str) and _VOLCANO_ID.match(d["volcano"])):
        raise Invalid("volcano must be a volcano id")
    if "label" in d and not (isinstance(d["label"], str) and len(d["label"]) <= 80):
        raise Invalid("label is text of at most 80 characters")
    if "input" in d and d["input"] not in INPUTS:
        raise Invalid(f"input is one of {', '.join(INPUTS)}")
    if "palette" in d and d["palette"] not in PALETTES:
        raise Invalid(f"palette is one of {', '.join(PALETTES)}")
    if d.get("span_c") is not None:
        s = d["span_c"]
        if not isinstance(s, list) or len(s) != 2:
            raise Invalid("span_c is [min, max] in °C")
        lo, hi = _num(s[0], "span_c min", -100, 3000), _num(s[1], "span_c max", -100, 3000)
        if hi <= lo:
            raise Invalid("span_c max must be above its min")
    if "scale" in d:
        _num(d["scale"], "scale", 1e-6, 100)
    if "offset" in d:
        _num(d["offset"], "offset", -1000, 1000)
    if d.get("baseline_h") is not None:
        _num(d["baseline_h"], "baseline_h", 1, 24 * 60)
    if d.get("anomaly_z") is not None:
        _num(d["anomaly_z"], "anomaly_z", 1, 50)
    rois = d.get("rois") or []
    if not isinstance(rois, list) or len(rois) > 24:
        raise Invalid("rois is a list of at most 24 regions")
    seen: set[str] = set()
    clean = []
    for i, r in enumerate(rois):
        where = f"rois[{i}]"
        r = _keys(r, {"id", "label", "kind", "polygon", "metric", "threshold_c"}, where)
        rid = r.get("id")
        if not isinstance(rid, str) or not _ROI_ID.match(rid) or rid == FRAME_ROI:
            raise Invalid(f"{where}.id is lower-case letters, digits and dashes (not {FRAME_ROI!r})")
        if rid in seen:
            raise Invalid(f"ROI {rid} appears twice")
        seen.add(rid)
        if not isinstance(r.get("label", ""), str) or len(r.get("label", "")) > 60:
            raise Invalid(f"{where}.label is text of at most 60 characters")
        if r.get("kind", "other") not in ROI_KINDS:
            raise Invalid(f"{where}.kind is one of {', '.join(ROI_KINDS)}")
        if r.get("metric", "p95") not in METRICS:
            raise Invalid(f"{where}.metric is one of {', '.join(METRICS)}")
        out = dict(r)
        out["polygon"] = _polygon(r.get("polygon"), where)
        if r.get("threshold_c") is not None:
            _num(r["threshold_c"], f"{where}.threshold_c", -50, 3000)
        clean.append(out)
    d = {**d, "rois": clean}
    return _canonical(d)


def validate(kind: str, scope: str, doc: Any) -> dict[str, Any]:  # noqa: ANN401
    """A document of either kind checked and normalised."""
    if kind == VOLCANO:
        return validate_volcano(scope, doc)
    if kind == CAMERA:
        return validate_camera(scope, doc)
    raise Invalid(f"unknown settings kind {kind!r}")


def volcano_tuning(vid: str, doc: dict[str, Any] | None) -> VolcanoTuning:
    """The tuning a volcano document gives, defaults where absent."""
    d = doc or {}
    h, c = d.get("hotspots") or {}, d.get("cameras") or {}
    a = h.get("alarm") or {}
    base = VolcanoTuning(vid)
    return VolcanoTuning(
        volcano=vid,
        radius_km=float(h.get("radius_km", base.radius_km)),
        min_confidence=str(h.get("min_confidence", base.min_confidence)),
        alarm=HotspotAlarm(
            bool(a.get("enabled", True)),
            float(a.get("new_within_h", base.alarm.new_within_h)),
            float(a.get("warning_vrp_mw", base.alarm.warning_vrp_mw)),
        ),
        baseline_h=float(c.get("baseline_h", base.baseline_h)),
        anomaly_z=float(c.get("anomaly_z", base.anomaly_z)),
        min_baseline=int(c.get("min_baseline", base.min_baseline)),
        stale_after_min=float(c.get("stale_after_min", base.stale_after_min)),
    )


def camera_tuning(sid: str, doc: dict[str, Any] | None) -> CameraTuning:
    """The tuning a camera document gives, defaults where absent."""
    d = doc or {}
    span = d.get("span_c")
    return CameraTuning(
        sid=sid,
        enabled=bool(d.get("enabled", True)),
        volcano=d.get("volcano"),
        label=str(d.get("label") or ""),
        input=str(d.get("input") or "auto"),
        palette=str(d.get("palette") or "ironbow"),
        span_c=(float(span[0]), float(span[1])) if span else None,
        scale=float(d.get("scale", 0.01)),
        offset=float(d.get("offset", -273.15)),
        baseline_h=float(d["baseline_h"]) if d.get("baseline_h") is not None else None,
        anomaly_z=float(d["anomaly_z"]) if d.get("anomaly_z") is not None else None,
        rois=tuple(
            Roi(
                r["id"],
                str(r.get("label") or r["id"]),
                str(r.get("kind") or "other"),
                tuple((float(p[0]), float(p[1])) for p in r["polygon"]),
                str(r.get("metric") or "p95"),
                float(r["threshold_c"]) if r.get("threshold_c") is not None else None,
            )
            for r in d.get("rois") or []
        ),
    )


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


def audit(actor: str, action: str, kind: str, scope: str, version: int) -> None:
    """One audit line per change."""
    LOG.info(
        "settings changed",
        extra={"audit": True, "actor": actor, "action": action, "kind": kind, "scope": scope, "version": version},
    )
