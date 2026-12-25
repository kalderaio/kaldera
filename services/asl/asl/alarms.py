"""High reduced displacement: for a volcano whose dr.alarm_cm2 is set, the network median of its DR (in the form its
wave setting names) for each of the last alarm_minutes minutes; the alarm stands while the median of those minutes
is at or above the threshold. The alarm system polls GET /v1/alarms."""

from __future__ import annotations

import statistics
from datetime import datetime, timedelta
from typing import Any

from .settings import Tuning
from .store import Store


def network_median(store: Store, tune: Tuning, now: datetime) -> tuple[float | None, int]:
    """The median over the window of each minute's station median, and the minutes it is made of."""
    rows = store.dr(tune.volcano, now - timedelta(minutes=tune.dr.alarm_minutes), now)
    by: dict[datetime, list[float]] = {}
    for r in rows:
        by.setdefault(r.time, []).append(r.surface_cm2 if tune.wave == "surface" else r.body_cm2)
    per_minute = [statistics.median(v) for v in by.values() if v]
    return (statistics.median(per_minute) if per_minute else None), len(per_minute)


def alarms(tunings: dict[str, Tuning], store: Store, now: datetime, volcano: str | None = None) -> list[dict[str, Any]]:
    """The alarms standing now."""
    out = []
    for vid, tune in sorted(tunings.items()):
        if (volcano and vid != volcano) or not tune.dr.enabled or tune.dr.alarm_cm2 <= 0:
            continue
        value, minutes = network_median(store, tune, now)
        if value is None or minutes < max(1, tune.dr.alarm_minutes // 2) or value < tune.dr.alarm_cm2:
            continue
        out.append(
            {
                "name": f"//asl.openkaldera.org/alarms/{vid}.dr_high",
                "id": f"{vid}.dr_high",
                "volcano_id": vid,
                "kind": "dr_high",
                "level": "warning",
                "value": round(value, 2),
                "threshold": tune.dr.alarm_cm2,
                "minutes": tune.dr.alarm_minutes,
                "wave": tune.wave,
                "detail": f"{tune.wave}-wave reduced displacement {value:.1f} cm² over {tune.dr.alarm_minutes} min"
                f" (threshold {tune.dr.alarm_cm2:g} cm²)",
            }
        )
    return out
