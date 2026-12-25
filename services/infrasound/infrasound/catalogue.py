"""Explosions into the catalogue, the way the platform's detectors report: an AUTO, automatic, preliminary event at the
estimated origin time, posted with the SDK's post_automatic, which merges into an overlapping automatic event another
detector posted rather than adding a second one. An overlapping event an analyst made or confirmed is left alone; the
detection only records it. Infrasound arrivals are not P or S, so the event carries no picks; the note says which
array saw it, from where, and how strong."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from .settings import VolcanoConf
from .store import DetectionRow

METHOD = "infrasound-array-v1"


def iso(t: datetime) -> str:
    """RFC 3339 in UTC with milliseconds."""
    return t.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def event_body(d: DetectionRow) -> dict[str, Any]:
    """The catalogue's form of an explosion."""
    asr = f", ASR {d.asr:g} Pa/(m/s)" if d.asr is not None else ""
    sim = " (simulated)" if d.simulated else ""
    duration = (d.onset - d.origin).total_seconds() + d.duration_s
    return {
        "catalogue": "main",
        "volcano": d.volcano,
        "time": iso(d.origin),
        "duration_s": round(max(1.0, duration), 2),
        "type": "AUTO",
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
        "method": METHOD,
        "note": (
            f"infrasound explosion{sim} on array {d.array_id}: back-azimuth {d.baz_deg:.1f} deg"
            f" ({d.baz_dev_deg:+.1f} from the vent), {d.velocity_m_s:.0f} m/s, correlation {d.correlation:.2f},"
            f" {d.peak_pa:.3g} Pa ({d.reduced_pa:.3g} Pa at 1 km){asr}"
        )[:3900],
        "picks": [],
    }


class CatalogueReporter:
    """Reports explosions through the SDK client (service:infrasound, analyst in main)."""

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client

    def __call__(self, d: DetectionRow, conf: VolcanoConf) -> tuple[str, str | None]:
        """(created | merged | matched, the event's id)."""
        body = event_body(d)
        t0 = d.origin
        t1 = t0 + timedelta(seconds=float(body["duration_s"]))
        for ev in self.client.list_events(d.volcano, t0 - timedelta(minutes=10), t1 + timedelta(seconds=5)):
            s0 = datetime.fromisoformat(str(ev["time"]).replace("Z", "+00:00"))
            s1 = s0 + timedelta(seconds=float(ev.get("duration_s") or 0))
            if (
                s0 <= t1
                and s1 >= t0
                and not (ev.get("evaluation_mode") == "automatic" and ev.get("evaluation_status") == "preliminary")
            ):
                return "matched", str(ev["id"])
        what, ev = self.client.post_automatic(body)
        return str(what), str(ev["id"])
