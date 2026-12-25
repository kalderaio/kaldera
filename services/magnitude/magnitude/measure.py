"""The measurements of one event: amplitudes on the volcano's magnitude streams, and ML, Md and energy for its types."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
from kaldera import Client, Event, NoDataError, parse_sid, rfc3339, steady
from obspy import Inventory, UTCDateTime
from obspy.geodetics import gps2dist_azimuth

from .coda import coda_duration, md_settings
from .displacement import amax_um, displacement
from .formulas import (
    METHOD_ENERGY,
    METHOD_MD,
    METHOD_ML,
    METHOD_ML_DISTANCE,
    distance_term,
    duration_magnitude,
    energy_joules,
    station_magnitude,
)

PAD = 60.0  # seconds read before and after the event, so the filters settle outside it
NOISE = 30.0  # seconds before the event used for the signal-to-noise ratio
MIN_DURATION = 3.0
EDGE = 1.0  # seconds around the event that must be free of gaps too
MIN_DISTANCE = 0.1  # km; the Picker's floor too
MIN_CLIPPED = 200.0  # counts from peak to peak; in a smaller signal equal samples are only its resolution


def onset(ev: Event, sid: str) -> UTCDateTime:
    """The stream's first P pick, else the event's first P pick, else the event time."""
    ps = [UTCDateTime(p["time"]) for p in ev.get("picks") or [] if p["phase"] == "P"]
    own = [UTCDateTime(p["time"]) for p in ev.get("picks") or [] if p["phase"] == "P" and p["sid"] == sid]
    return min(own or ps or [UTCDateTime(ev["time"])])


def distance_km(ev: Event, inv: Inventory, sid: str) -> float:
    """Epicentral distance from the event's origin to the stream's station; 0 without an origin."""
    o = ev.get("origin")
    if not o:
        return 0.0
    net, sta, loc, cha = parse_sid(sid)
    c = inv.get_coordinates(f"{net}.{sta}.{loc}.{cha}", UTCDateTime(ev["time"]))
    return float(gps2dist_azimuth(o["latitude"], o["longitude"], c["latitude"], c["longitude"])[0] / 1000)


def source(ev: Event, volcano: dict[str, Any]) -> tuple[float, float, float] | None:
    """Latitude, longitude and depth (km below sea level) of the event's origin. Without one: under the summit, at sea
    level or 1 km below the summit, whichever is deeper; None when the volcano has no summit either."""
    o = ev.get("origin")
    if o:
        return o["latitude"], o["longitude"], float(o.get("depth_km") or 0)
    summit = (volcano.get("location") or {}).get("summit")
    if not summit:
        return None
    return summit["lat"], summit["lon"], max(0.0, 1 - float(summit.get("elevation_m") or 0) / 1000)


def hypocentral_km(at: tuple[float, float, float], inv: Inventory, sid: str, time: UTCDateTime) -> float:
    """Straight-line distance from a source to the stream's station, at its elevation."""
    net, sta, loc, cha = parse_sid(sid)
    c = inv.get_coordinates(f"{net}.{sta}.{loc}.{cha}", time)
    epicentral = gps2dist_azimuth(at[0], at[1], c["latitude"], c["longitude"])[0] / 1000
    return max(MIN_DISTANCE, math.hypot(epicentral, at[2] + (c["elevation"] - c["local_depth"]) / 1000))


def has_gap(gaps: list[Any], begin: UTCDateTime, end: UTCDateTime) -> bool:
    """Whether data are missing inside [begin, end]; gaps as ObsPy's Stream.get_gaps lists them."""
    return any(g[6] > 0 and g[4] < end and g[5] > begin for g in gaps)


def clipped(x: np.ndarray) -> bool:
    """Whether raw counts are cut off at a digitizer's limit: the largest or the smallest value held for two samples or
    more, on three separate peaks, with few samples one count short of it (a smooth peak rounded to whole counts has
    many). Analogue telemetry that saturates softly has no such flat tops and is not found."""
    if len(x) < 2 or float(np.max(x)) - float(np.min(x)) < MIN_CLIPPED:
        return False
    for limit, inward in ((np.max(x), -1), (np.min(x), 1)):
        if np.count_nonzero(x == limit) <= 3 * np.count_nonzero(x == limit + inward):
            continue
        at = np.concatenate(([0], (np.asarray(x) == limit).astype(np.int8), [0]))
        d = np.diff(at)
        if np.count_nonzero(np.flatnonzero(d == -1) - np.flatnonzero(d == 1) >= 2) >= 3:
            return True
    return False


def spread(values: list[float]) -> float | None:
    """1.4826 times the median absolute deviation; None for fewer than two values."""
    if len(values) < 2:
        return None
    return round(float(1.4826 * np.median(np.abs(np.asarray(values) - np.median(values)))), 3)


def preferred(magnitudes: list[dict[str, Any]], order: list[str]) -> dict[str, Any] | None:
    """The first magnitude by the volcano's order, else the first computed."""
    for t in order:
        for m in magnitudes:
            if m["type"] == t:
                return m
    return magnitudes[0] if magnitudes else None


def measure(client: Client, ev: Event, volcano: dict[str, Any], inventories: dict[str, Inventory]) -> dict[str, Any]:
    """The measurements for one event, as PUT /v1/events/{id}/measurements takes them."""
    settings = volcano.get("magnitude") or {}
    md = md_settings(settings)
    streams: list[str] = settings.get("streams") or []
    pre_filt = [float(x) for x in (settings.get("pre_filter") or [0.5, 1, 45, 50])]
    water_level = float(settings.get("water_level") or 60)
    constant = float(settings.get("ml_constant") or 1.4)
    distance: dict[str, Any] = settings.get("ml_distance") or {}
    at = source(ev, volcano) if distance else None
    has_ml = ev["type"] in (settings.get("types") or []) and (at is not None or not distance)
    begin = UTCDateTime(ev["time"])
    end = begin + max(float(ev["duration_s"]), MIN_DURATION)
    amplitudes: list[dict[str, Any]] = []
    ml: list[float] = []
    mds: list[float] = []
    for sid in streams:
        net, sta, loc, cha = parse_sid(sid)
        t_on = onset(ev, sid)
        try:
            st = client.get_waveforms(
                net, sta, loc, cha, min(begin, t_on - md.noise_s) - PAD, max(end, t_on + md.max_s) + PAD
            )
        except NoDataError:
            continue
        gaps = steady(st).get_gaps()
        # A straight line over a gap: zeros would be a step as large as the digitizer's offset, which reads as ground
        # motion once the instrument is removed.
        st.merge(fill_value="interpolate")
        if not st:
            continue
        if sid not in inventories:
            inventories[sid] = client.get_stations(
                level="response", network=net, station=sta, location=loc or "--", channel=cha
            )
        tau = coda_duration(st[0], t_on, md, end, begin)
        heard = tau is not None and not has_gap(gaps, min(begin, t_on) - md.noise_s, t_on + tau + md.quiet_s)
        if tau is not None and heard and tau >= md.smooth_s:
            mds.append(duration_magnitude(tau, distance_km(ev, inventories[sid], sid), md.a, md.b, md.c))
        if has_gap(gaps, begin - EDGE, end + EDGE):  # the peak may be in what is missing
            continue
        if clipped(st[0].slice(begin, end).data):  # the ground moved more than was recorded; Md does not need the peak
            continue
        disp, method = displacement(st, inventories[sid], pre_filt, water_level)
        a = amax_um(disp[0], begin, end)
        if a is None or a <= 0:
            continue
        noise = amax_um(disp[0], begin - NOISE, begin - 1)
        amp: dict[str, Any] = {
            "sid": sid,
            "type": "Amax",
            "value": round(a, 6),
            "unit": "um",
            "begin": rfc3339(begin.datetime),
            "end": rfc3339(end.datetime),
            "method": method,
        }
        if noise:
            amp["snr"] = round(a / noise, 3)
        amplitudes.append(amp)
        if not has_ml:
            continue
        m = station_magnitude(a, constant)
        if at is not None:
            r = hypocentral_km(at, inventories[sid], sid, begin)
            m += distance_term(r, float(distance.get("a") or 0), float(distance.get("b") or 0))
        amp.update(magnitude_type="ML", station_magnitude=round(m, 3))
        ml.append(m)
    out: dict[str, Any] = {
        "based_on_version": ev["version"],
        "origin_id": ev.get("preferred_origin_id") or "",
        "amplitudes": amplitudes,
    }
    if ev["type"] not in (settings.get("types") or []):
        return out
    magnitudes = []
    for kind, values, method in (("ML", ml, METHOD_ML_DISTANCE if distance else METHOD_ML), ("Md", mds, METHOD_MD)):
        if values:
            value = float(np.mean(values)) if kind == "ML" else float(np.median(values))
            magnitudes.append(
                {
                    "type": kind,
                    "value": round(value, 3),
                    "method": method,
                    "station_count": len(values),
                    "uncertainty": spread(values),
                }
            )
    best = preferred(magnitudes, settings.get("order") or ["ML", "Md"])
    if best is not None:  # energy from the stored value, so anyone can recompute it
        out.update(
            magnitudes=magnitudes,
            magnitude=best["value"],
            magnitude_type=best["type"],
            magnitude_method=best["method"],
            energy_j=energy_joules(best["value"]),
            energy_method=METHOD_ENERGY,
        )
    return out
