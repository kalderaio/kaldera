"""Spectral measures per minute for each station's vertical channel, published as the station's derived streams."""

from __future__ import annotations

import logging
from datetime import timezone
from typing import Any

import numpy as np
from kaldera import Client, NoDataError, first_channel, steady
from obspy import UTCDateTime

from .measures import Config, measure

Output = tuple[str, str]
Target = tuple[str, str, str, str, frozenset[Output]]

LOG = logging.getLogger("spectral")
MINUTE = 60
MIN_COVERAGE = 0.95
PAD = 10
CHUNK = 3600
SCALE = 1000
INT32 = 2**31 - 1
SSAM_LOC, FI_LOC, DSAR_LOC, RATIO_CHA = "SS", "FI", "DS", "UXZ"
_warned: set[tuple[float, str, str]] = set()


def ssam_channel(band: int) -> str:
    """The channel of SSAM band k, lowest first: UX0 to UXF."""
    return f"UX{band:X}"


def sid(net: str, sta: str, loc: str, cha: str) -> str:
    """The SID of a derived stream."""
    return f"FDSN:{net}_{sta}_{loc}_{cha[0]}_{cha[1]}_{cha[2]}"


def outputs(cfg: Config) -> list[Output]:
    """Every output stream (location, channel) for the configured bands."""
    out = [(SSAM_LOC, ssam_channel(k)) for k in range(len(cfg.ssam))]
    return [*out, (FI_LOC, RATIO_CHA), (DSAR_LOC, RATIO_CHA)]


def targets(client: Client, input_channel: str, cfg: Config) -> list[Target]:
    """(net, sta, loc, cha, registered outputs) of each station with an input channel and registered outputs; cha is the
    first of input_channel (HHZ, or HHZ,EHZ for mixed sensors) that the station has."""
    wanted = set(outputs(cfg))
    registered = client.get_stations(level="channel", location=f"{SSAM_LOC},{FI_LOC},{DSAR_LOC}", channel="UX?")
    have: dict[tuple[str, str], set[Output]] = {}
    for n in registered:
        for s in n:
            for c in s:
                if (c.location_code, c.code) in wanted:
                    have.setdefault((n.code, s.code), set()).add((c.location_code, c.code))
    out: dict[tuple[str, str], Target] = {}
    for n in client.get_stations(level="channel", channel=input_channel):
        for s in n:
            cha = first_channel(input_channel, {c.code for c in s})
            for c in sorted(s, key=lambda c: c.location_code):
                key = (n.code, s.code)
                if c.code == cha and key in have and key not in out:
                    out[key] = (n.code, s.code, c.location_code, c.code, frozenset(have[key]))
    return sorted(out.values())


def _grid(trace_list: list[Any], start: UTCDateTime, npts: int, rate: float) -> tuple[np.ndarray, np.ndarray]:
    x = np.zeros(npts)
    present = np.zeros(npts, dtype=bool)
    for tr in trace_list:
        i0 = round((tr.stats.starttime - start) * rate)
        data = np.asarray(tr.data, dtype=np.float64)
        a, b = max(i0, 0), min(i0 + len(data), npts)
        if a < b:
            x[a:b] = data[a - i0 : b - i0]
            present[a:b] = True
    return x, present


def minute_values(
    trace_list: list[Any], start: UTCDateTime, minutes: int, rate: float, cfg: Config
) -> dict[Output, dict[int, int]]:
    """Values per output and minute, from traces covering [start - PAD, start + minutes + PAD].

    Each minute is measured on its own window, the minute with PAD seconds of neighbouring samples on each side
    where present, so a value does not depend on how a computation is split into windows.
    """
    want, pad = round(MINUTE * rate), round(PAD * rate)
    x, present = _grid(trace_list, start - PAD, minutes * want + 2 * pad, rate)
    values: dict[Output, dict[int, int]] = {o: {} for o in outputs(cfg)}
    for m in range(minutes):
        a, b = m * want, (m + 1) * want + 2 * pad
        if np.count_nonzero(present[a + pad : b - pad]) < MIN_COVERAGE * want:
            continue
        idx = np.flatnonzero(present[a:b])
        lo, hi = a + idx[0], a + idx[-1] + 1
        inner = slice(max(a + pad, lo) - lo, min(b - pad, hi) - lo)
        r = measure(x[lo:hi], present[lo:hi], inner, rate, cfg)
        for k, v in enumerate(r.ssam):
            if v is not None:
                values[(SSAM_LOC, ssam_channel(k))][m] = round(v)
        for o, ratio in (((FI_LOC, RATIO_CHA), r.fi), ((DSAR_LOC, RATIO_CHA), r.dsar)):
            if ratio is not None and abs(ratio * SCALE) <= INT32:
                values[o][m] = round(ratio * SCALE)
    return values


def above_nyquist(cfg: Config, rate: float) -> list[Output]:
    """The outputs whose bands do not fit below the Nyquist frequency of rate."""
    nyq = rate / 2
    out = [(SSAM_LOC, ssam_channel(k)) for k, b in enumerate(cfg.ssam) if b[1] > nyq]
    if max(cfg.fi_lower[1], cfg.fi_upper[1]) > nyq:
        out.append((FI_LOC, RATIO_CHA))
    if max(cfg.dsar_num[1], cfg.dsar_den[1]) > nyq:
        out.append((DSAR_LOC, RATIO_CHA))
    return out


def _publish(client: Client, sid_: str, start: UTCDateTime, values: dict[int, int], minutes: int) -> int:
    published = 0
    run: list[tuple[int, int]] = []
    for m in range(minutes + 1):
        if m in values:
            run.append((m, values[m]))
            continue
        if run:
            t0 = (start + run[0][0] * MINUTE).datetime.replace(tzinfo=timezone.utc)
            client.append(sid_, t0, 1 / MINUTE, [v for _, v in run])
            published += len(run)
            run = []
    return published


def compute(
    client: Client,
    start: UTCDateTime,
    end: UTCDateTime,
    input_channel: str,
    cfg: Config,
    stations: frozenset[str] | None = None,
) -> int:
    """Compute and publish the measures for whole minutes in [start, end), for the stations (NET.STA; None: every
    one). Returns the number of values published."""
    start = UTCDateTime(int(start.timestamp // MINUTE) * MINUTE)
    end = UTCDateTime(int(end.timestamp // MINUTE) * MINUTE)
    if end <= start:
        return 0
    published = 0
    for net, sta, loc, cha, registered in targets(client, input_channel, cfg):
        if stations is not None and f"{net}.{sta}" not in stations:
            continue
        for c0 in range(int(start.timestamp), int(end.timestamp), CHUNK):
            t0 = UTCDateTime(c0)
            minutes = int((min(t0 + CHUNK, end) - t0) // MINUTE)
            try:
                st = client.get_waveforms(net, sta, loc, cha, t0 - PAD, t0 + minutes * MINUTE + PAD)
            except NoDataError:
                continue
            st = steady(st.select(network=net, station=sta, location=loc, channel=cha))
            if not st:
                continue
            rate = st[0].stats.sampling_rate
            st = st.select(sampling_rate=rate)
            st.merge(method=-1)
            values = minute_values(list(st), t0, minutes, rate, cfg)
            skipped = [o for o in above_nyquist(cfg, rate) if o in registered]
            if skipped and (rate, net, sta) not in _warned:
                _warned.add((rate, net, sta))
                names = ", ".join(f"{o[0]}.{o[1]}" for o in skipped)
                LOG.warning("spectral %s.%s: %s not published, bands above Nyquist at %g Hz", net, sta, names, rate)
            n = 0
            for o in sorted(registered):
                n += _publish(client, sid(net, sta, *o), t0, values[o], minutes)
            published += n
            LOG.info("spectral %s.%s %s: %d values over %d minutes", net, sta, t0, n, minutes)
    return published
