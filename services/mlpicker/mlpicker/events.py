"""Associated picks in the catalogue's form, and posting them (merged with another detector's event if it overlaps)."""

from __future__ import annotations

import logging
from typing import Any

from kaldera import Client, PlatformError, rfc3339
from obspy import UTCDateTime

from .model import Pick

LOG = logging.getLogger("mlpicker")
MAX_UNCERTAINTY_S = 2.0


def vertical_sid(station: str, channels: str = "HH?") -> str:
    """The SID of a station's vertical channel in the channels' band (HH? gives HHZ), where its picks are placed."""
    return f"FDSN:{station}_{channels[0]}_{channels[1]}_Z"


def to_pick(p: Pick, weights: str, channels: str = "HH?") -> dict[str, Any]:
    """The catalogue's form of a pick."""
    return {
        "sid": vertical_sid(p.station, channels),
        "phase": p.phase,
        "time": rfc3339(UTCDateTime(p.time).datetime),
        "uncertainty_s": round(min(MAX_UNCERTAINTY_S, max(0.01, p.width / 2)), 3),
        "probability": round(min(1.0, max(0.0, p.prob)), 3),
        "mode": "automatic",
        "method": f"phasenet-{weights}-v1",
    }


def key(p: Pick) -> tuple[str, str, float]:
    """A pick's identity: station, phase and time."""
    return (p.station, p.phase, p.time)


class PickStore:
    """Stores picks in the catalogue once each, remembering their ids for a while, so an event links the stored picks
    and a pick stored with an event is not stored again."""

    def __init__(self, client: Client, volcano: str, weights: str, channels: str = "HH?") -> None:
        self.client, self.volcano, self.weights, self.channels = client, volcano, weights, channels
        self.ids: dict[tuple[str, str, float], str] = {}

    def store(self, picks: list[Pick]) -> dict[tuple[str, str, float], str]:
        """Store those not stored yet; returns the ids of all that are stored."""
        new = [p for p in picks if key(p) not in self.ids]
        if new:
            try:
                out = self.client.post_picks(self.volcano, [to_pick(p, self.weights, self.channels) for p in new])
                self.ids.update({key(p): o["id"] for p, o in zip(new, out, strict=True)})
            except PlatformError as e:
                LOG.warning("storing %d picks failed: %s", len(new), e)
        return {key(p): self.ids[key(p)] for p in picks if key(p) in self.ids}

    def forget(self, before: float) -> None:
        """Drop the ids of picks before a time (they will not be seen again)."""
        self.ids = {k: v for k, v in self.ids.items() if k[2] >= before}


def to_event(
    volcano: str,
    picks: list[Pick],
    weights: str,
    channels: str = "HH?",
    ids: dict[tuple[str, str, float], str] | None = None,
) -> dict[str, Any]:
    """The catalogue's form of an associated event; ids are its stored picks' ids."""
    first = min(picks, key=lambda p: p.time)
    last = max(p.time for p in picks)
    notes = ", ".join(f"{p.station.split('_')[1]} {p.phase} {p.prob:.2f}" for p in picks)
    return {
        "volcano": volcano,
        "time": rfc3339(UTCDateTime(first.time).datetime),
        "duration_s": round(max(5.0, last - first.time) + 10.0, 2),
        "type": "AUTO",
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
        "first_station": vertical_sid(first.station, channels),
        "method": f"phasenet-{weights}-v1",
        "note": f"PhaseNet ({weights}): {notes}",
        "picks": [
            {**to_pick(p, weights, channels), **({"id": ids[key(p)]} if ids and key(p) in ids else {})} for p in picks
        ],
    }


def post(
    client: Client,
    volcano: str,
    events: list[list[Pick]],
    weights: str,
    channels: str = "HH?",
    store: PickStore | None = None,
) -> None:
    """Post or merge each event, its picks stored first when a store is given."""
    for picks in events:
        ids = store.store(picks) if store else None
        body = to_event(volcano, picks, weights, channels, ids)
        try:
            what, ev = client.post_automatic(body)
            LOG.info("event %s %s at %s: %d picks", ev["id"], what, body["time"], len(picks))
        except PlatformError as e:
            LOG.warning("posting an event failed: %s", e)
