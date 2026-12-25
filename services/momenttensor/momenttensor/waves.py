"""Station data for an inversion: the stations to use, ground displacement with the response removed, rotated to
Z, R, T, band-passed and resampled onto the Green's functions' time axis."""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

import numpy as np
from scipy.signal import butter, sosfiltfilt

LOG = logging.getLogger("momenttensor.waves")
PAD_S = 60.0  # data read either side of the window, for the taper and the filters


def bandpass(x: np.ndarray, band_hz: tuple[float, float], dt: float) -> np.ndarray:
    """Zero-phase 4-pole Butterworth band-pass along the last axis; the same for data and Green's functions."""
    sos = butter(4, [band_hz[0], min(band_hz[1], 0.45 / dt)], "bandpass", fs=1 / dt, output="sos")
    return np.asarray(sosfiltfilt(sos, x, axis=-1))


@dataclass(frozen=True)
class StationMeta:
    """A station's position."""

    network: str
    station: str
    latitude: float
    longitude: float
    elevation_m: float

    @property
    def code(self) -> str:
        """NET.STA."""
        return f"{self.network}.{self.station}"


def distance_azimuth(lat0: float, lon0: float, lat1: float, lon1: float) -> tuple[float, float, float]:
    """Distance (m), azimuth from the first point to the second and back-azimuth (degrees) on the WGS84
    ellipsoid."""
    from obspy.geodetics import gps2dist_azimuth

    d, az, baz = gps2dist_azimuth(lat0, lon0, lat1, lon1)
    return float(d), float(az), float(baz)


class Source(Protocol):
    """Where station metadata and waveforms come from."""

    def stations(self, codes: tuple[str, ...], channels: str, at: datetime) -> list[StationMeta]: ...  # noqa: D102
    def waveforms(self, meta: StationMeta, channels: str, start: datetime, end: datetime) -> Any: ...  # noqa: D102, ANN401
    def inventory(self, meta: StationMeta, channels: str, at: datetime) -> Any: ...  # noqa: D102, ANN401


class PlatformSource:
    """The platform's FDSN services through the SDK."""

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client

    def stations(self, codes: tuple[str, ...], channels: str, at: datetime) -> list[StationMeta]:
        """The stations with matching channels open at the time (only codes, when given)."""
        sel: dict[str, Any] = {"channel": channels, "starttime": at, "endtime": at}
        if codes:
            sel["network"] = ",".join(sorted({c.split(".")[0] for c in codes}))
            sel["station"] = ",".join(sorted({c.split(".")[1] for c in codes if "." in c}))
        inv = self.client.get_stations(level="station", **sel)
        out = []
        for n in inv:
            for s in n:
                m = StationMeta(n.code, s.code, float(s.latitude), float(s.longitude), float(s.elevation or 0))
                if not codes or m.code in codes:
                    out.append(m)
        return out

    def waveforms(self, meta: StationMeta, channels: str, start: datetime, end: datetime) -> Any:  # noqa: ANN401
        """An ObsPy stream."""
        return self.client.get_waveforms(meta.network, meta.station, "*", channels, start, end)

    def inventory(self, meta: StationMeta, channels: str, at: datetime) -> Any:  # noqa: ANN401
        """The channels' responses."""
        return self.client.get_stations(
            level="response", network=meta.network, station=meta.station, channel=channels, starttime=at, endtime=at
        )


def _group(st: Any) -> tuple[Any, str]:  # noqa: ANN401
    """The first location and instrument with three components, and its sid prefix (LOC_B_S)."""
    groups: dict[tuple[str, str], list[Any]] = {}
    for tr in st:
        groups.setdefault((tr.stats.location, tr.stats.channel[:2]), []).append(tr)
    for (loc, inst), trs in sorted(groups.items()):
        if len({tr.stats.channel[2] for tr in trs}) >= 3:
            sub = st.select(location=loc, channel=inst + "?")
            return sub, f"{loc}_{inst[0]}_{inst[1]}"
    raise ValueError("no three-component instrument")


def prepare(
    st: Any,  # noqa: ANN401 (obspy.Stream)
    inv: Any,  # noqa: ANN401 (obspy.Inventory)
    origin_time: datetime,
    back_azimuth: float,
    band_hz: tuple[float, float],
    dt: float,
    window_s: float,
) -> tuple[np.ndarray, str]:
    """(3, nw) Z, R, T displacement in metres from the origin time, and the instrument's sid suffix
    (LOC_B_S). ValueError when the station cannot be used."""
    from kaldera import steady
    from obspy import UTCDateTime

    st, inst = _group(steady(st.copy()))
    t0 = UTCDateTime(origin_time)
    if any(g[6] > 0 and g[4] < t0 + window_s and g[5] > t0 for g in st.get_gaps()):
        raise ValueError("a gap in the window")
    st.merge(method=1, fill_value="interpolate")  # zeros would make a step as large as the digitizer's offset
    for tr in st:
        if tr.stats.starttime > t0 - 5 or tr.stats.endtime < t0 + window_s + 5:
            raise ValueError(f"{tr.id}: the data do not cover the window")
    fs = min(tr.stats.sampling_rate for tr in st)
    lo, hi = band_hz
    nyq = fs / 2
    pre_filt = [lo / 2, lo, min(4 * hi, 0.7 * nyq), min(8 * hi, 0.9 * nyq)]
    if not pre_filt[1] < pre_filt[2] < pre_filt[3]:
        raise ValueError(f"the sampling rate {fs} Hz is too low for the band")
    st.detrend("demean")
    st.detrend("linear")
    st.taper(max_percentage=0.05, type="cosine")
    st.remove_response(inventory=inv, output="DISP", pre_filt=pre_filt, water_level=60)
    st.rotate("->ZNE", inventory=inv)
    st.rotate("NE->RT", back_azimuth=back_azimuth)
    n_pad = math.ceil(PAD_S / dt)
    nw = round(window_s / dt)
    out = np.full((3, nw), np.nan)
    for i, c in enumerate("ZRT"):
        sel = st.select(component=c)
        if not sel:
            continue
        tr = sel[0]
        tr.filter("lowpass", freq=min(0.4 / dt, 0.45 * tr.stats.sampling_rate), corners=4, zerophase=True)
        start = t0 - n_pad * dt
        npts = nw + 2 * n_pad
        if tr.stats.starttime > start or tr.stats.endtime < start + (npts - 1) * dt:
            tr.trim(start, start + (npts - 1) * dt, pad=True, fill_value=0.0)
        tr.interpolate(sampling_rate=1 / dt, starttime=start, npts=npts, method="lanczos", a=8)
        x = bandpass(np.asarray(tr.data, dtype=np.float64), band_hz, dt)
        out[i] = x[n_pad : n_pad + nw]
    if np.isnan(out).all():
        raise ValueError("no usable component")
    return out, inst
