"""Buffers, the model and the associator together: records in, complete events out."""

from __future__ import annotations

import time

from obspy import Trace

from .associate import SAME_PICK_S, Associator
from .buffers import EDGE_S, STEP_S, WINDOW_S, Buffers
from .model import Model, Pick


class Picker:
    """Buffers, the model and the associator; feed() takes ObsPy traces as they arrive."""

    def __init__(self, model: Model, min_stations: int) -> None:
        self.model = model
        self.buffers = Buffers()
        self.assoc = Associator(min_stations)
        self.last_window = 0.0
        self.pending: list[Pick] = []  # every pick, until no later window can replace it
        self.final: list[Pick] = []

    def feed(self, tr: Trace, infer: bool = True) -> list[list[Pick]]:
        """Process one record; returns the events that are complete. Without infer (a follower replica) the buffers
        and windows advance but the model does not run, so a takeover starts with full buffers at little cost."""
        station = self.buffers.add(tr)
        latest = 0.0
        for end, st in self.buffers.due(station):
            self.last_window = time.time()
            if not infer:
                continue
            picks = [p for p in self.model(st) if end - WINDOW_S + EDGE_S <= p.time < end - EDGE_S]
            self.assoc.add(picks)
            self._keep(picks)
            latest = end
        if not latest:
            return []
        # The slowest live station decides how far every station's picks are known; a station silent for two
        # minutes no longer holds the others back.
        ends = self.buffers.next_end
        newest = max(ends.values())
        known = min(v for v in ends.values() if newest - v < 120) - STEP_S - EDGE_S
        # A later window keeps picks from WINDOW_S before its end: older ones are final.
        settled = known + STEP_S + EDGE_S - WINDOW_S + EDGE_S - SAME_PICK_S
        self.final += [p for p in self.pending if p.time < settled]
        self.pending = [p for p in self.pending if p.time >= settled]
        return self.assoc.collect(known)

    def _keep(self, new: list[Pick]) -> None:
        """Every pick once, as the associator keeps them: the same station and phase within SAME_PICK_S is one."""
        for p in new:
            i = next(
                (
                    i
                    for i, q in enumerate(self.pending)
                    if q.station == p.station and q.phase == p.phase and abs(q.time - p.time) < SAME_PICK_S
                ),
                None,
            )
            if i is None:
                self.pending.append(p)
            elif p.prob > self.pending[i].prob:
                self.pending[i] = p

    def take_final(self) -> list[Pick]:
        """The picks no later window can change, since the last call: every pick the model made, for the catalogue."""
        out, self.final = self.final, []
        return out
