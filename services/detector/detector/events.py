"""Detected events in the catalogue's form, and posting them (merged with another detector's when they overlap)."""

from __future__ import annotations

import logging
from typing import Any

from kaldera import Client, PlatformError, rfc3339
from kaldera.lease import Leader
from obspy import UTCDateTime

from .network import Trigger

LOG = logging.getLogger("detector")
METHOD = "stalta-v1"


def to_pick(t: Trigger) -> dict[str, Any]:
    """A trigger's onset as a P pick."""
    return {
        "sid": t.sid,
        "phase": "P",
        "time": rfc3339(UTCDateTime(t.on).datetime),
        "mode": "automatic",
        "method": METHOD,
    }


def to_event(volcano: str, ev: dict[str, Any], ids: list[str] | None = None) -> dict[str, Any]:
    """The catalogue's form of a detected event; ids are its picks' ids, once they are stored."""
    triggers: list[Trigger] = ev["triggers"]
    first = min(triggers, key=lambda t: t.on)
    return {
        "catalogue": "main",
        "volcano": volcano,
        "time": rfc3339(UTCDateTime(ev["time"]).datetime),
        "duration_s": round(ev["duration"], 2),
        "type": "AUTO",
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
        "first_station": first.sid,
        "method": METHOD,
        "note": "STA/LTA on " + ", ".join(f"{t.sid.split('_')[1]} ({t.peak:.1f})" for t in triggers),
        "picks": [{**to_pick(t), **({"id": ids[i]} if ids else {})} for i, t in enumerate(triggers)],
    }


def post(client: Client, body: dict[str, Any], separate: bool = False) -> None:
    """Post one event, merged into an overlapping event another detector (the ML picker) posted, not duplicated. A
    separate one began with a burst: it is not merged into the event before it."""
    try:
        what, created = client.post_automatic(body, separate=separate)
        LOG.info(
            "event %s %s at %s, %.0f s, %d stations",
            created["id"],
            what,
            body["time"],
            body["duration_s"],
            len(body["picks"]),
        )
    except PlatformError as e:
        LOG.warning("posting an event failed: %s", e)


def post_picks(client: Client, volcano: str, triggers: list[Trigger]) -> list[str]:
    """Store triggers as picks; returns their ids (empty when the platform refused them)."""
    if not triggers:
        return []
    try:
        return [p["id"] for p in client.post_picks(volcano, [to_pick(t) for t in triggers])]
    except PlatformError as e:
        LOG.warning("posting %d picks failed: %s", len(triggers), e)
        return []


def post_all(
    client: Client, volcano: str, events: list[dict[str, Any]], leader: Leader, lone: list[Trigger] | None = None
) -> int:
    """Post the events, each with its picks stored first so the event links them by id, and the triggers no event
    took as picks of their own, if this replica leads; a follower detects the same (its filters stay warm for a
    takeover) and drops them. Returns how many events were posted."""
    if not leader.is_leader():
        return 0
    post_picks(client, volcano, lone or [])
    for ev in events:
        ids = post_picks(client, volcano, ev["triggers"])
        post(client, to_event(volcano, ev, ids or None), separate=ev["separate"])
    return len(events)
