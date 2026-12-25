"""Where ground motion, station positions, terrain and events come from: the platform (FDSN dataselect and station
with responses, the twin's volcano scene, the events service), or a fake in tests."""

from __future__ import annotations

import json
import logging
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Protocol

import numpy as np

from .amplitude import Motion, motion_from_velocity
from .geo import Terrain, terrain_from_scene

LOG = logging.getLogger("asl.waves")
PAD_S = 30.0


@dataclass(frozen=True)
class StationMeta:
    """A station's position."""

    code: str  # NET.STA
    lat: float
    lon: float
    elevation_m: float


class Source(Protocol):
    """What the pipeline and the calibration read."""

    def stations(self, codes: list[str], channel: str) -> list[StationMeta]:
        """Positions of the stations that have the channel."""
        ...

    def motion(
        self, codes: list[str], channel: str, band: tuple[float, float], start: float, end: float
    ) -> dict[str, Motion]:
        """Band-passed velocity and displacement per station over [start, end) (Unix seconds)."""
        ...

    def terrain(self, volcano: str) -> Terrain | None:
        """The volcano's elevation grid, or None."""
        ...

    def event(self, event_id: str) -> dict[str, Any]:
        """A catalogue event with its preferred origin."""
        ...


class PlatformSource:
    """The platform through the SDK client; inventories are kept ten minutes and terrain six hours."""

    def __init__(self, client: Any, twin_url: str = "") -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client
        self.twin_url = twin_url.rstrip("/")
        self._inv: dict[tuple[str, str], tuple[float, Any]] = {}
        self._terrain: dict[str, tuple[float, Terrain | None]] = {}
        self._lock = threading.Lock()

    def _inventory(self, codes: list[str], channel: str) -> Any:  # noqa: ANN401 (obspy Inventory)
        nets = sorted({c.split(".")[0] for c in codes})
        stas = sorted({c.split(".")[1] for c in codes})
        key = (",".join(sorted(codes)), channel)
        with self._lock:
            hit = self._inv.get(key)
        if hit and time.monotonic() - hit[0] < 600:
            return hit[1]
        inv = self.client.get_stations(
            level="response", network=",".join(nets), station=",".join(stas), channel=channel
        )
        with self._lock:
            self._inv[key] = (time.monotonic(), inv)
        return inv

    def stations(self, codes: list[str], channel: str) -> list[StationMeta]:
        """Positions from FDSN station."""
        if not codes:
            return []
        inv = self._inventory(codes, channel)
        out = []
        for n in inv:
            for s in n:
                code = f"{n.code}.{s.code}"
                if code in codes:
                    out.append(StationMeta(code, float(s.latitude), float(s.longitude), float(s.elevation)))
        return sorted(out, key=lambda m: m.code)

    def motion(
        self, codes: list[str], channel: str, band: tuple[float, float], start: float, end: float
    ) -> dict[str, Motion]:
        """Response-corrected through ObsPy; gaps come back as NaN."""
        from kaldera import NoDataError
        from obspy import Trace, UTCDateTime

        if not codes:
            return {}
        inv = self._inventory(codes, channel)
        sel = [
            (c.split(".")[0], c.split(".")[1], "*", channel, UTCDateTime(start - PAD_S), UTCDateTime(end + PAD_S))
            for c in codes
        ]
        try:
            st = self.client.get_waveforms_bulk(sel)
        except NoDataError:
            return {}
        out: dict[str, Motion] = {}
        for code in codes:
            net, sta = code.split(".")
            sub = st.select(network=net, station=sta, channel=channel)
            if not sub:
                continue
            loc = sub[0].stats.location
            sub = sub.select(location=loc)
            rate = float(sub[0].stats.sampling_rate)
            t0, t1 = UTCDateTime(start - PAD_S), UTCDateTime(end + PAD_S)
            n = round((t1 - t0) * rate)
            raw = np.full(n, np.nan)
            for tr in sub:
                i0 = round((tr.stats.starttime - t0) * rate)
                data = tr.data.astype(np.float64)
                lo, hi = max(i0, 0), min(i0 + len(data), n)
                if hi > lo:
                    raw[lo:hi] = data[lo - i0 : hi - i0]
            gaps = ~np.isfinite(raw)
            if gaps.mean() > 0.5:
                continue
            fill = float(np.nanmean(raw))
            tr = Trace(
                np.where(gaps, fill, raw),
                header={
                    "network": net,
                    "station": sta,
                    "location": loc,
                    "channel": channel,
                    "sampling_rate": rate,
                    "starttime": t0,
                },
            )
            top = min(band[1] * 1.5, 0.45 * rate)
            try:
                tr.remove_response(
                    inventory=inv,
                    output="VEL",
                    pre_filt=(band[0] * 0.5, band[0] * 0.8, min(band[1] * 1.25, top * 0.95), top),
                    water_level=None,
                    taper=True,
                    taper_fraction=0.02,
                )
            except Exception as e:  # ObsPy raises many kinds for a missing or unusable response
                # A response given only as its overall sensitivity (no stages) is flat in the band, which the
                # motion is filtered to below.
                try:
                    sens = inv.get_response(tr.id, tr.stats.starttime).instrument_sensitivity
                    if not sens.value or (sens.input_units or "").upper() not in ("M/S", "M/SEC"):
                        raise ValueError("no velocity sensitivity")
                    tr.detrend("demean").taper(0.02)
                    tr.data = tr.data / sens.value
                except Exception:
                    LOG.warning("%s: no usable response: %s", code, e)
                    continue
            m = motion_from_velocity(code, float(t0.timestamp), rate, tr.data, band)
            if gaps.any():
                widen = np.convolve(gaps.astype(float), np.ones(int(rate)), mode="same") > 0
                m.velocity[widen] = np.nan
                m.displacement[widen] = np.nan
            out[code] = m
        return out

    def terrain(self, volcano: str) -> Terrain | None:
        """From the twin's volcano scene, when the twin is configured and has a DEM."""
        if not self.twin_url:
            return None
        with self._lock:
            hit = self._terrain.get(volcano)
        if hit and time.monotonic() - hit[0] < 6 * 3600:
            return hit[1]
        url = f"{self.twin_url}/v1/volcanoes/{urllib.parse.quote(volcano)}/scene?days=1"
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {self.client.token}"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                t = terrain_from_scene(json.loads(r.read()))
        except (OSError, ValueError, urllib.error.HTTPError) as e:
            LOG.warning("terrain for %s not read: %s", volcano, e)
            t = None
        with self._lock:
            self._terrain[volcano] = (time.monotonic(), t)
        return t

    def event(self, event_id: str) -> dict[str, Any]:
        """From the events service."""
        out: dict[str, Any] = self.client.get_event(event_id)
        return out
