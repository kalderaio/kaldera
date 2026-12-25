"""The conditions the alarm system polls (GET /v1/alarms), and their recorded onsets and ends.

- roi_threshold (warning): an ROI's latest sample, still fresh, at or above the ROI's threshold.
- roi_anomaly (watch): an ROI's latest fresh sample anomalous against its rolling baseline.
- hotspot (watch, warning at the VRP limit): satellite hotspots near the volcano acquired within new_within_h hours.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from . import firms
from .cameras import World
from .settings import FRAME_ROI
from .store import Store

BASE = "//thermal.openkaldera.org/alarms/"


def iso(t: datetime) -> str:
    """RFC 3339 in UTC with Z."""
    return t.isoformat().replace("+00:00", "Z")


def current(store: Store, world: World, now: datetime, volcano: str | None = None) -> list[dict[str, Any]]:
    """The alarms standing now."""
    vols, cams = world.snapshot()
    out: list[dict[str, Any]] = []
    for sid, cam in sorted(cams.items()):
        vid = cam.volcano or ""
        if volcano and vid != volcano:
            continue
        tune = world.camera_tuning(sid)
        if not tune.enabled:
            continue
        vt = world.volcano_tuning(vid)
        latest = store.latest_samples(sid)
        name = tune.label or sid
        for roi in tune.rois:
            s = latest.get(roi.id)
            if s is None or s.at < now - timedelta(minutes=vt.stale_after_min):
                continue
            v = s.metric(roi.metric)
            if roi.threshold_c is not None and v >= roi.threshold_c:
                out.append(
                    _alarm(
                        f"{vid}.{sid}.{roi.id}.threshold",
                        vid,
                        "roi_threshold",
                        "warning",
                        v,
                        roi.threshold_c,
                        s.at,
                        f"{name} {roi.label}: {roi.metric} {v:.1f} °C at or above {roi.threshold_c:g} °C",
                        camera=sid,
                        roi=roi.id,
                    )
                )
            elif s.anomalous:
                out.append(
                    _alarm(
                        f"{vid}.{sid}.{roi.id}.anomaly",
                        vid,
                        "roi_anomaly",
                        "watch",
                        v,
                        s.baseline_c,
                        s.at,
                        f"{name} {roi.label}: {roi.metric} {v:.1f} °C, {s.z:.1f} deviations above its baseline of"
                        f" {s.baseline_c:.1f} °C",
                        camera=sid,
                        roi=roi.id,
                    )
                )
        if not tune.rois:
            s = latest.get(FRAME_ROI)
            if s is not None and s.anomalous and s.at >= now - timedelta(minutes=vt.stale_after_min):
                out.append(
                    _alarm(
                        f"{vid}.{sid}.{FRAME_ROI}.anomaly",
                        vid,
                        "roi_anomaly",
                        "watch",
                        s.max_c,
                        s.baseline_c,
                        s.at,
                        f"{name}: frame maximum {s.max_c:.1f} °C, {s.z:.1f} deviations above its baseline",
                        camera=sid,
                        roi=FRAME_ROI,
                    )
                )
    for vid in sorted(vols):
        if volcano and vid != volcano:
            continue
        vt = world.volcano_tuning(vid)
        if not vt.alarm.enabled:
            continue
        recent = store.hotspots(vid, now - timedelta(hours=vt.alarm.new_within_h), now + timedelta(minutes=1))
        if not recent:
            continue
        passes = firms.overpasses(recent)
        peak = max((p["vrp_mw"] or 0.0 for p in passes), default=0.0)
        level = "warning" if peak >= vt.alarm.warning_vrp_mw else "watch"
        last = max(h.acquired_at for h in recent)
        out.append(
            _alarm(
                f"{vid}.hotspot",
                vid,
                "hotspot",
                level,
                peak,
                vt.alarm.warning_vrp_mw,
                last,
                f"{len(recent)} satellite hotspots in {len(passes)} overpasses within {vt.radius_km:g} km in the last"
                f" {vt.alarm.new_within_h:g} h; peak VRP {peak:.1f} MW",
            )
        )
    return out


def _alarm(
    key: str,
    vid: str,
    kind: str,
    level: str,
    value: float,
    threshold: float | None,
    at: datetime,
    detail: str,
    camera: str | None = None,
    roi: str | None = None,
) -> dict[str, Any]:
    return {
        "name": BASE + key,
        "id": key,
        "volcano_id": vid,
        "kind": kind,
        "level": level,
        "value": round(value, 3),
        "threshold": round(threshold, 3) if threshold is not None else None,
        "at": iso(at),
        "camera": camera,
        "roi": roi,
        "detail": detail,
    }


def record(store: Store, world: World, now: datetime) -> set[str]:
    """Record onsets and ends since the last pass; returns the keys standing now."""
    cur = {a["id"]: a for a in current(store, world, now)}
    for key, a in cur.items():
        store.open_alarm(key, a["volcano_id"], a["kind"], a["camera"] or a["volcano_id"], float(a["value"]), now)
    for h in store.alarm_history(None, 1000):
        if h.ended_at is None and h.key not in cur:
            store.close_alarm(h.key, now)
    return set(cur)


def history_out(store: Store, volcano: str | None) -> list[dict[str, Any]]:
    """Recorded onsets and ends, newest first."""
    return [
        {
            "id": str(h.id),
            "key": h.key,
            "volcano_id": h.volcano,
            "kind": h.kind,
            "subject": h.subject,
            "peak": h.peak,
            "since": iso(h.since),
            "ended_at": iso(h.ended_at) if h.ended_at else None,
        }
        for h in store.alarm_history(volcano)
    ]
