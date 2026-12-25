"""A sudden jump in a family's rate. Per family, the events in the last window_h hours (members, and template
detections that are neither members nor another detection of the same event) against its rate over the
baseline_days before that window, scaled to one window. An alarm stands while the count is at least min_events and
at least factor times the baseline (a family with no baseline needs min_events). The alarm system polls
GET /v1/alarms; every minute the service records when each alarm began and ended."""

from __future__ import annotations

import bisect
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from .matcher import iso
from .settings import Tuning
from .store import Detection, Store


@dataclass
class Rate:
    """One family's counts now."""

    volcano: str
    family: str
    label: str
    recent: int
    baseline: float  # per window
    threshold: float
    firing: bool


SAME_S = 2.0


def new_detections(members: list[datetime], dets: list[Detection]) -> list[Detection]:
    """The detections that are not a member, nor another detection of the same event (within SAME_S), in time
    order."""
    seen = sorted(members)
    out = []
    for d in sorted(dets, key=lambda d: d.time):
        i = bisect.bisect_left(seen, d.time - timedelta(seconds=SAME_S))
        if i < len(seen) and abs((seen[i] - d.time).total_seconds()) <= SAME_S:
            continue
        bisect.insort(seen, d.time)
        out.append(d)
    return out


def times_of(store: Store, family_id: str, volcano: str, start: datetime, end: datetime) -> list[datetime]:
    """The family's event times in [start, end): members, and the detections of its templates that are new events."""
    evs = store.events_by_id(store.members(family_id))
    members = [e.time for e in evs.values() if start <= e.time < end]
    dets = [
        d
        for d in store.detections(volcano=volcano, start=start, end=end)
        if d.family_id == family_id and (d.event_id is None or d.event_id not in evs)
    ]
    return sorted(members + [d.time for d in new_detections(members, dets)])


def rates(store: Store, tune: Tuning, now: datetime) -> list[Rate]:
    """Every live family's rate check."""
    a = tune.alarm
    win = timedelta(hours=a.window_h)
    base_start = now - win - timedelta(days=a.baseline_days)
    windows = a.baseline_days * 24 / a.window_h
    out = []
    for f in store.families(tune.volcano):
        ts = times_of(store, f.id, tune.volcano, base_start, now + timedelta(seconds=1))
        recent = sum(1 for t in ts if t >= now - win)
        base = (len(ts) - recent) / windows
        thr = max(float(a.min_events), a.factor * base)
        out.append(Rate(tune.volcano, f.id, f.label, recent, round(base, 3), round(thr, 2), recent >= thr))
    return out


def alarms(store: Store, tunings: dict[str, Tuning], now: datetime, volcano: str | None = None) -> list[dict[str, Any]]:
    """The alarms standing now."""
    out = []
    for vid, tune in sorted(tunings.items()):
        if not tune.enabled or (volcano and vid != volcano):
            continue
        for r in rates(store, tune, now):
            if not r.firing:
                continue
            name = r.label or r.family
            out.append(
                {
                    "name": f"//similarity.openkaldera.org/alarms/{vid}.{r.family}",
                    "id": f"{vid}.{r.family}",
                    "volcano_id": vid,
                    "family_id": r.family,
                    "kind": "rate_jump",
                    "level": "warning",
                    "value": r.recent,
                    "baseline": r.baseline,
                    "threshold": r.threshold,
                    "window_h": tune.alarm.window_h,
                    "detail": f"family {name}: {r.recent} events in {tune.alarm.window_h} h against"
                    f" {r.baseline:g} per {tune.alarm.window_h} h before",
                }
            )
    return out


def record(store: Store, tunings: dict[str, Tuning], now: datetime) -> set[str]:
    """Record onsets and ends since the last pass; returns the keys standing now."""
    current = {a["id"]: a for a in alarms(store, tunings, now)}
    for key, a in current.items():
        store.open_alarm(key, a["volcano_id"], a["family_id"], float(a["value"]), now)
    for h in store.alarm_history(None, 1000):
        if h.ended_at is None and h.key not in current:
            store.close_alarm(h.key, now)
    return set(current)


def history_out(store: Store, volcano: str | None) -> list[dict[str, Any]]:
    """The recorded onsets and ends, newest first."""
    return [
        {
            "id": str(h.id),
            "key": h.key,
            "volcano_id": h.volcano,
            "family_id": h.family_id,
            "peak": h.peak,
            "since": iso(h.since),
            "ended_at": iso(h.ended_at) if h.ended_at else None,
        }
        for h in store.alarm_history(volcano)
    ]
