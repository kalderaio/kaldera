"""RSAM per minute for each station's vertical channel, published as the station's derived RSAM stream."""

from __future__ import annotations

import logging
from datetime import timezone
from typing import Any

import numpy as np
from kaldera import Client, NoDataError, first_channel, steady
from obspy import UTCDateTime

Target = tuple[str, str, str, str]

LOG = logging.getLogger("rsam")
MINUTE = 60
MIN_COVERAGE = 0.95
RSAM_LOC, RSAM_CHA = "RS", "UXZ"


def rsam_sid(net: str, sta: str) -> str:
    """The SID of a station's RSAM stream."""
    return f"FDSN:{net}_{sta}_{RSAM_LOC}_{RSAM_CHA[0]}_{RSAM_CHA[1]}_{RSAM_CHA[2]}"


def targets(client: Client, input_channel: str) -> list[Target]:
    """(net, sta, loc, cha) of every input channel whose station has a registered RSAM stream; cha is the first of
    input_channel (HHZ, or HHZ,EHZ for mixed sensors) that the station has."""
    inputs = client.get_stations(level="channel", channel=input_channel)
    outputs = client.get_stations(level="channel", location=RSAM_LOC, channel=RSAM_CHA)
    have = {(n.code, s.code) for n in outputs for s in n}
    out: set[Target] = set()
    for n in inputs:
        for s in n:
            cha = first_channel(input_channel, {c.code for c in s})
            for c in s:
                if c.code == cha and (n.code, s.code) in have:
                    out.add((n.code, s.code, c.location_code, c.code))
    return sorted(out)


def minute_values(trace_list: list[Any], start: UTCDateTime, minutes: int, rate: float) -> dict[int, int]:
    """RSAM per minute from a list of traces. Returns {minute_index: value} for minutes with enough samples."""
    want = round(MINUTE * rate)
    values: dict[int, int] = {}
    for m in range(minutes):
        t0 = start + m * MINUTE
        chunks: list[Any] = []
        for tr in trace_list:
            seg = tr.slice(t0, t0 + MINUTE - 1.0 / rate, nearest_sample=False)
            if seg.stats.npts:
                chunks.append(np.asarray(seg.data, dtype=np.float64))
        if not chunks:
            continue
        x = np.concatenate(chunks)
        if len(x) < MIN_COVERAGE * want:
            continue
        values[m] = round(float(np.mean(np.abs(x - np.mean(x)))))
    return values


def compute(
    client: Client, start: UTCDateTime, end: UTCDateTime, input_channel: str, stations: frozenset[str] | None = None
) -> int:
    """Compute and publish RSAM for whole minutes in [start, end), for the stations (NET.STA; None: every one).
    Returns the number of values published."""
    start = UTCDateTime(int(start.timestamp // MINUTE) * MINUTE)
    end = UTCDateTime(int(end.timestamp // MINUTE) * MINUTE)
    minutes = int((end - start) // MINUTE)
    if minutes <= 0:
        return 0
    published = 0
    for net, sta, loc, cha in targets(client, input_channel):
        if stations is not None and f"{net}.{sta}" not in stations:
            continue
        try:
            st = client.get_waveforms(net, sta, loc, cha, start, end)
        except NoDataError:
            continue
        st = steady(st.select(network=net, station=sta, location=loc, channel=cha))
        if not st:
            continue
        rate = st[0].stats.sampling_rate
        st.merge(method=-1)  # join contiguous records, keep gaps as separate traces
        values = minute_values(list(st), start, minutes, rate)
        # Publish runs of consecutive minutes; a missing minute starts a new run.
        run: list[tuple[int, int]] = []
        for m in range(minutes + 1):
            if m in values:
                run.append((m, values[m]))
                continue
            if run:
                first = run[0][0]
                client.append(
                    rsam_sid(net, sta),
                    (start + first * MINUTE).datetime.replace(tzinfo=timezone.utc),
                    1 / MINUTE,
                    [v for _, v in run],
                )
                published += len(run)
                run = []
        LOG.info("rsam %s.%s: %d of %d minutes", net, sta, len(values), minutes)
    return published
