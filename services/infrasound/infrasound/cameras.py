"""Per-camera settings for dome and rockfall tracking: which volcano the camera watches, the baseline and regions
drawn on its image, its geometry (distance to the dome, horizontal field of view) and the detection levels."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from .dome import Baseline, Roi

_SID = re.compile(r"^FDSN:[A-Z0-9]{1,8}_[A-Z0-9-]{1,8}_[A-Z0-9-]{0,8}_[A-Z0-9]_[A-Z0-9]_[A-Z0-9]$")
_VOLCANO = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_ROI_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")
FIELDS = {
    "volcano",
    "label",
    "kind",
    "enabled",
    "baseline",
    "sky",
    "distance_m",
    "hfov_deg",
    "rois",
    "levels",
    "profile_every_min",
    "link_window_s",
}
LEVELS = {
    "change": (25.0, 2, 255),
    "min_changed": (0.004, 0.0001, 0.5),
    "glow": (200.0, 1, 255),
    "min_hot_px": (20, 1, 1e6),
}


class Invalid(ValueError):
    """Settings that do not validate (400)."""


@dataclass(frozen=True)
class Levels:
    """When a region's change or glow is a detection."""

    change: float = 25.0  # brightness change, 0..255
    min_changed: float = 0.004  # share of the region
    glow: float = 200.0
    min_hot_px: int = 20


@dataclass(frozen=True)
class Camera:
    """One camera's settings as stored."""

    sid: str
    volcano: str
    label: str
    kind: str  # visible | thermal
    enabled: bool
    baseline: Baseline | None
    sky: str  # bright | dark
    distance_m: float
    hfov_deg: float
    rois: tuple[tuple[Roi, str], ...]  # with each region's name
    levels: Levels
    profile_every_min: int
    link_window_s: float
    version: int = 0
    updated_by: str = ""
    updated_at: datetime | None = None

    @property
    def thermal(self) -> bool:
        """Whether the camera sees heat."""
        return self.kind == "thermal"

    def body(self) -> dict[str, Any]:
        """The settings as given in a PUT."""
        b = self.baseline
        return {
            "volcano": self.volcano,
            "label": self.label,
            "kind": self.kind,
            "enabled": self.enabled,
            "baseline": None if b is None else {"x0": b.x0, "y0": b.y0, "x1": b.x1, "y1": b.y1, "search": b.search},
            "sky": self.sky,
            "distance_m": self.distance_m,
            "hfov_deg": self.hfov_deg,
            "rois": [
                {"id": r.id, "name": n, "kind": r.kind, "x": r.x, "y": r.y, "w": r.w, "h": r.h} for r, n in self.rois
            ],
            "levels": {
                "change": self.levels.change,
                "min_changed": self.levels.min_changed,
                "glow": self.levels.glow,
                "min_hot_px": self.levels.min_hot_px,
            },
            "profile_every_min": self.profile_every_min,
            "link_window_s": self.link_window_s,
        }


def _frac(v: Any, where: str) -> float:  # noqa: ANN401
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 <= v <= 1:
        raise Invalid(f"{where} is a fraction of the image, 0 to 1")
    return float(v)


def _num(v: Any, where: str, lo: float, hi: float) -> float:  # noqa: ANN401
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
        raise Invalid(f"{where} must be a number from {lo:g} to {hi:g}")
    return float(v)


def parse(sid: str, b: Any) -> Camera:  # noqa: ANN401
    """A camera's settings from a request body; Invalid otherwise."""
    if not _SID.match(sid):
        raise Invalid("the camera is a still stream's FDSN source identifier")
    if not isinstance(b, dict):
        raise Invalid("the body must be an object")
    unknown = set(b) - FIELDS - {"version"}
    if unknown:
        raise Invalid(f"unknown fields: {', '.join(sorted(unknown))}")
    vol = b.get("volcano")
    if not isinstance(vol, str) or not _VOLCANO.match(vol):
        raise Invalid("volcano: a volcano id")
    label = b.get("label", "")
    if not isinstance(label, str) or len(label) > 80:
        raise Invalid("label: at most 80 characters")
    kind = b.get("kind", "visible")
    if kind not in ("visible", "thermal"):
        raise Invalid("kind: visible or thermal")
    sky = b.get("sky", "dark" if kind == "thermal" else "bright")
    if sky not in ("bright", "dark"):
        raise Invalid("sky: bright or dark")
    base = None
    if b.get("baseline") is not None:
        bl = b["baseline"]
        if not isinstance(bl, dict) or set(bl) - {"x0", "y0", "x1", "y1", "search"}:
            raise Invalid("baseline: {x0, y0, x1, y1, search}")
        base = Baseline(
            _frac(bl.get("x0"), "baseline.x0"),
            _frac(bl.get("y0"), "baseline.y0"),
            _frac(bl.get("x1"), "baseline.x1"),
            _frac(bl.get("y1"), "baseline.y1"),
            _num(bl.get("search", 0.4), "baseline.search", 0.05, 1),
        )
        if abs(base.x1 - base.x0) < 0.05:
            raise Invalid("baseline: at least 5% of the image wide")
        if abs(base.y1 - base.y0) > abs(base.x1 - base.x0):
            raise Invalid("baseline: the dome's foot runs across the image, not up it")
    rois = []
    raw = b.get("rois", [])
    if not isinstance(raw, list) or len(raw) > 12:
        raise Invalid("rois: at most 12 regions")
    for i, r in enumerate(raw):
        w = f"rois[{i}]"
        if not isinstance(r, dict) or set(r) - {"id", "name", "kind", "x", "y", "w", "h"}:
            raise Invalid(f"{w}: {{id, name, kind, x, y, w, h}}")
        rid = r.get("id")
        if not isinstance(rid, str) or not _ROI_ID.match(rid):
            raise Invalid(f"{w}.id: letters, digits, _ and -, at most 32")
        name = r.get("name", rid)
        if not isinstance(name, str) or len(name) > 60:
            raise Invalid(f"{w}.name: at most 60 characters")
        if r.get("kind") not in ("rockfall", "incandescence"):
            raise Invalid(f"{w}.kind: rockfall or incandescence")
        roi = Roi(
            rid,
            r["kind"],
            _frac(r.get("x"), f"{w}.x"),
            _frac(r.get("y"), f"{w}.y"),
            _frac(r.get("w"), f"{w}.w"),
            _frac(r.get("h"), f"{w}.h"),
        )
        if roi.w < 0.01 or roi.h < 0.01 or roi.x + roi.w > 1.0001 or roi.y + roi.h > 1.0001:
            raise Invalid(f"{w}: inside the image and at least 1% each way")
        rois.append((roi, name))
    if len({r.id for r, _ in rois}) != len(rois):
        raise Invalid("rois: ids must be unique")
    lv = b.get("levels") or {}
    if not isinstance(lv, dict) or set(lv) - set(LEVELS):
        raise Invalid(f"levels: {', '.join(sorted(LEVELS))}")
    vals = {k: _num(lv.get(k, d), f"levels.{k}", lo, hi) for k, (d, lo, hi) in LEVELS.items()}
    enabled = b.get("enabled", True)
    if not isinstance(enabled, bool):
        raise Invalid("enabled: true or false")
    return Camera(
        sid=sid,
        volcano=vol,
        label=label,
        kind=kind,
        enabled=enabled,
        baseline=base,
        sky=sky,
        distance_m=_num(b.get("distance_m", 5000), "distance_m", 50, 100_000),
        hfov_deg=_num(b.get("hfov_deg", 45), "hfov_deg", 1, 170),
        rois=tuple(rois),
        levels=Levels(vals["change"], vals["min_changed"], vals["glow"], int(vals["min_hot_px"])),
        profile_every_min=int(_num(b.get("profile_every_min", 10), "profile_every_min", 1, 1440)),
        link_window_s=_num(b.get("link_window_s", 60), "link_window_s", 5, 3600),
    )
