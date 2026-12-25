"""Detections into the catalogue, the way the platform's detectors report: an AUTO, automatic, preliminary event
posted with the SDK's post_automatic, which merges into an overlapping automatic event another detector posted
rather than adding a second one. An overlapping event an analyst made or confirmed is left alone; the detection
only records it. Each event posted or merged carries the method template-v1 and a note naming the template, its
family and the correlation, and a pick per station that matched, at the template's moveout.

A reviewer can take a run's posted events back out. Only an event still the service's own is removed: automatic,
preliminary and carrying template-v1 alone (no other detector merged into it)."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from .matcher import iso
from .settings import Tuning
from .store import Detection, Template

METHOD = "template-v1"


def event_body(d: Detection, tpl: Template, tune: Tuning) -> dict[str, Any]:
    """The catalogue's form of a detection."""
    picks = []
    for ch in tpl.channels:
        if ch.station not in d.station_cc:
            continue
        at = d.time + timedelta(seconds=ch.offset_s + tune.pre_s)
        picks.append({"sid": ch.sid, "phase": tune.phase, "time": iso(at), "onset": "", "mode": "automatic"})
    first = min(picks, key=lambda p: p["time"])["sid"] if picks else ""
    fam = f", family {tpl.family_id}" if tpl.family_id else ""
    return {
        "catalogue": "main",
        "volcano": tune.volcano,
        "time": iso(d.time),
        "duration_s": round(tpl.duration_s, 2),
        "type": "AUTO",
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
        "first_station": first,
        "method": METHOD,
        "note": f"template {tpl.name} ({tpl.id}{fam}) CC {d.cc:.2f} on {d.stations} stations"[:3900],
        "picks": sorted(picks, key=lambda p: p["time"]),
    }


class CatalogueReporter:
    """Reports detections through the SDK client (service:similarity, analyst in main)."""

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client

    def __call__(self, d: Detection, tpl: Template, tune: Tuning) -> tuple[str, str | None]:
        """(created | merged | matched, the event's id)."""
        t0 = d.time
        t1 = t0 + timedelta(seconds=tpl.duration_s)
        near = self.client.list_events(tune.volcano, t0 - timedelta(minutes=10), t1 + timedelta(seconds=5))
        for ev in near:
            from .multiplets import ts

            s0 = ts(ev["time"])
            s1 = s0 + timedelta(seconds=float(ev.get("duration_s") or 0))
            if (
                s0 <= t1
                and s1 >= t0
                and not (ev.get("evaluation_mode") == "automatic" and ev.get("evaluation_status") == "preliminary")
            ):
                return "matched", str(ev["id"])
        what, ev = self.client.post_automatic(event_body(d, tpl, tune))
        return str(what), str(ev["id"])


class CatalogueRetractor:
    """Removes an event the service posted, through the SDK client, while it is still only the service's."""

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client

    def __call__(self, event_id: str) -> str:
        """removed | gone (already deleted) | reviewed (an analyst took it up) | shared (another detector's too)."""
        from kaldera import PlatformError

        for _attempt in range(3):
            try:
                ev = self.client.get_event(event_id)
            except PlatformError as e:
                if e.status == 404:
                    return "gone"
                raise
            if ev.get("deleted_at"):
                return "gone"
            if ev.get("evaluation_mode") != "automatic" or ev.get("evaluation_status") != "preliminary":
                return "reviewed"
            if ev.get("method") != METHOD:
                return "shared"
            try:
                self.client.delete_event(event_id, int(ev["version"]))
            except PlatformError as e:
                if e.status == 412:
                    continue
                raise
            return "removed"
        raise RuntimeError(f"event {event_id} kept changing; not removed")
