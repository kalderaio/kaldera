"""Each station's recent three components, and which model windows are due."""

from __future__ import annotations

from collections.abc import Iterable

from kaldera import steady
from obspy import Stream, Trace, UTCDateTime

WINDOW_S = 60.0
STEP_S = 20.0
EDGE_S = 10.0  # picks this close to a window's edge are left to the neighbouring window


class Buffers:
    """The last few minutes of each station's components, and which windows are due."""

    def __init__(self) -> None:
        self.traces: dict[str, dict[str, Trace]] = {}  # station → component → trace
        self.next_end: dict[str, float] = {}

    def add(self, tr: Trace) -> str:
        """Append a record to its station's component; returns the station."""
        s = tr.stats
        station = f"{s.network}_{s.station}_{s.location}"
        comps = self.traces.setdefault(station, {})
        comp = s.channel[-1]
        cur = comps.get(comp)
        if cur is None or tr.stats.starttime > cur.stats.endtime + 1.5 * cur.stats.delta:
            comps[comp] = tr.copy()  # first, or after a gap: start again
        elif tr.stats.endtime > cur.stats.endtime:
            merged = steady(Stream([cur, tr.copy()])).merge(method=1)
            comps[comp] = merged[0]
        keep_from = comps[comp].stats.endtime - (WINDOW_S + 2 * STEP_S)
        if comps[comp].stats.starttime < keep_from:
            comps[comp].trim(starttime=keep_from)
        return station

    def due(self, station: str) -> Iterable[tuple[float, Stream]]:
        """The windows of a station whose data are complete on all three components, oldest first."""
        comps = self.traces.get(station, {})
        if len(comps) < 3:
            return
        start = max(float(tr.stats.starttime.timestamp) for tr in comps.values())
        end = min(float(tr.stats.endtime.timestamp) for tr in comps.values())
        nxt = self.next_end.get(station)
        if nxt is None:
            nxt = (start // STEP_S + 1) * STEP_S + WINDOW_S  # the first window that fits after the data start
        while nxt <= end:
            if nxt - WINDOW_S >= start:
                t0, t1 = UTCDateTime(nxt - WINDOW_S), UTCDateTime(nxt)
                yield nxt, Stream([tr.slice(t0, t1) for tr in comps.values()])
            nxt += STEP_S
        self.next_end[station] = nxt
