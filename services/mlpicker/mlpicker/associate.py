"""Picks combined into network events: one pick per station and phase, P coincidence, S attached."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field

from .buffers import EDGE_S, STEP_S
from .model import Pick

SAME_PICK_S = 1.0
ASSOC_S = 10.0
S_AFTER_S = 30.0


@dataclass
class Associator:
    """Picks combined into network events."""

    min_stations: int
    picks: list[Pick] = field(default_factory=list)

    def add(self, new: Iterable[Pick]) -> None:
        """Keep each pick once: the same station and phase within SAME_PICK_S is one pick (the more probable)."""
        for p in new:
            dup = next(
                (
                    q
                    for q in self.picks
                    if q.station == p.station and q.phase == p.phase and abs(q.time - p.time) < SAME_PICK_S
                ),
                None,
            )
            if dup is None:
                self.picks.append(p)
            elif p.prob > dup.prob:
                self.picks[self.picks.index(dup)] = p

    def collect(self, now: float) -> list[list[Pick]]:
        """Events whose picks are all known by now (every window covering them has run)."""
        out: list[list[Pick]] = []
        ps = sorted((p for p in self.picks if p.phase == "P"), key=lambda p: p.time)
        while ps:
            first = ps[0]
            if now < first.time + S_AFTER_S + EDGE_S + STEP_S:
                break  # S picks and later stations may still come
            group: dict[str, Pick] = {}
            for p in ps:
                if p.time - first.time <= ASSOC_S and p.station not in group:
                    group[p.station] = p
            used = list(group.values())
            if len(group) >= self.min_stations:
                for station, p in group.items():
                    s = min(
                        (
                            q
                            for q in self.picks
                            if q.station == station and q.phase == "S" and p.time < q.time <= p.time + S_AFTER_S
                        ),
                        key=lambda q: q.time,
                        default=None,
                    )
                    if s is not None:
                        used.append(s)
                out.append(sorted(used, key=lambda q: q.time))
            for p in used if len(group) >= self.min_stations else [first]:
                if p in self.picks:
                    self.picks.remove(p)
            ps = sorted((p for p in self.picks if p.phase == "P"), key=lambda p: p.time)
        # Forget S picks no P can claim any more.
        self.picks = [p for p in self.picks if p.phase == "P" or now - p.time < S_AFTER_S + ASSOC_S + EDGE_S + STEP_S]
        return out
