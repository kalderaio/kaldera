"""Explosion alarms: per volcano, while an explosion was detected in the last window_min minutes with a reduced
pressure at or above the watch level (warning at the warning level). The alarm system polls GET /v1/alarms."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from .settings import VolcanoConf
from .store import Store


def standing(
    store: Store, confs: dict[str, VolcanoConf], now: datetime, volcano: str | None = None
) -> list[dict[str, Any]]:
    """The alarms standing now."""
    out = []
    for vid, conf in sorted(confs.items()):
        if volcano and vid != volcano:
            continue
        a = conf.alarm
        since = now - timedelta(minutes=a.window_min)
        exp = list(store.detections(since, now + timedelta(seconds=1), volcano=vid, kind="explosion"))
        if not exp:
            continue
        top = max(exp, key=lambda d: d.reduced_pa)
        if top.reduced_pa < a.watch_reduced_pa:
            continue
        level = "warning" if top.reduced_pa >= a.warning_reduced_pa else "watch"
        out.append(
            {
                "name": f"//infrasound.openkaldera.org/alarms/{vid}.explosion",
                "id": f"{vid}.explosion",
                "volcano_id": vid,
                "kind": "explosion",
                "level": level,
                "value": top.reduced_pa,
                "threshold": a.warning_reduced_pa if level == "warning" else a.watch_reduced_pa,
                "count": len(exp),
                "window_min": a.window_min,
                "array_id": top.array_id,
                "since": min(d.onset for d in exp).isoformat().replace("+00:00", "Z"),
                "detail": f"{len(exp)} explosion{'s' if len(exp) != 1 else ''} in {a.window_min} min, largest"
                f" {top.reduced_pa:.3g} Pa at 1 km on array {top.array_id}" + (" (simulated)" if top.simulated else ""),
            }
        )
    return out
