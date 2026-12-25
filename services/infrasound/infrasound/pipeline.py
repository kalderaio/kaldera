"""The processing loops: each array's data in blocks behind real time (windows, then detections, then the catalogue),
each camera's new stills (rockfall, incandescence and, every so often, the dome profile), and linking camera
detections to seismic events by time."""

from __future__ import annotations

import logging
import math
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from .array import Element, azimuth_deg, bandpass, distance_km, geometry, sliding
from .cameras import Camera
from .detect import acoustic_seismic_ratio, describe, groups, open_at_end
from .dome import Frame, changed_fraction, hot_pixels, metres_per_pixel, profile
from .settings import ArrayConf, VolcanoConf
from .source import ArrayContext, ImageSource, WaveSource
from .store import CameraDetection, DetectionRow, ProfileRow, Store, WindowRow

LOG = logging.getLogger("infrasound.pipeline")
UTC = timezone.utc
BLOCK_S = 600.0
MAX_BLOCK_S = 3600.0
FIRST_S = 3600.0
CATCH_UP_S = 6 * 3600.0
MIN_PROFILE_QUALITY = 0.15

Reporter = Callable[[DetectionRow, VolcanoConf], tuple[str, str | None]]


def floor_to(t: datetime, step_s: float) -> datetime:
    """t rounded down to a whole number of steps since the epoch."""
    s = t.timestamp()
    return datetime.fromtimestamp(math.floor(s / step_s) * step_s, UTC)


@dataclass
class Layout:
    """An array as placed: the elements with a position, their geometry and the vent seen from the centre."""

    elements: list[Element]
    vent: tuple[float, float] | None
    missing: list[str] = field(default_factory=list)

    @property
    def geo(self) -> Any:  # noqa: ANN401
        """The local geometry."""
        return geometry(self.elements)

    def vent_bearing(self) -> tuple[float, float] | None:
        """(azimuth from the array's centre to the vent, distance in km)."""
        if self.vent is None or len(self.elements) < 3:
            return None
        g = self.geo
        return azimuth_deg(g.lon, g.lat, *self.vent), distance_km(g.lon, g.lat, *self.vent)


@dataclass
class ArrayState:
    """What the API tells about an array's processing."""

    processed_to: datetime | None = None
    error: str = ""
    elements: int = 0


class ArrayProcessor:
    """Runs every configured array forward."""

    def __init__(
        self,
        store: Store,
        waves: WaveSource,
        vents: Callable[[str], tuple[float, float] | None],
        report: Reporter | None = None,
    ) -> None:
        self.store, self.waves, self.vents, self.report = store, waves, vents, report
        self.state: dict[str, ArrayState] = {}

    def layout(self, conf: VolcanoConf, arr: ArrayConf) -> Layout:
        """Where the array's elements are: the document's coordinates, else station metadata."""
        sids = [f"{e.sid}.{arr.channel}" for e in arr.elements]
        need = [s for s, e in zip(sids, arr.elements, strict=True) if e.lon is None]
        known = self.waves.positions(need) if need else {}
        els, missing = [], []
        for s, e in zip(sids, arr.elements, strict=True):
            if e.lon is not None and e.lat is not None:
                els.append(Element(s, e.lon, e.lat, e.elevation_m or 0.0))
            elif s in known:
                lon, lat, h = known[s]
                els.append(Element(s, lon, lat, e.elevation_m if e.elevation_m is not None else h))
            else:
                missing.append(s)
        return Layout(els, conf.vent or self.vents(conf.volcano), missing)

    def run(self, confs: dict[str, VolcanoConf], now: datetime) -> int:
        """Every array as far as the data allows; returns the detections made."""
        n = 0
        for conf in confs.values():
            for arr in conf.arrays:
                st = self.state.setdefault(arr.id, ArrayState())
                try:
                    n += self.process(conf, arr, now)
                    st.error = ""
                except Exception as e:  # one array's failure leaves the others running
                    st.error = str(e)[:300]
                    LOG.warning("array %s not processed: %s", arr.id, e)
        return n

    def process(self, conf: VolcanoConf, arr: ArrayConf, now: datetime) -> int:
        """One array from its cursor to real time less the lag."""
        st = self.state.setdefault(arr.id, ArrayState())
        lay = self.layout(conf, arr)
        st.elements = len(lay.elements)
        if len(lay.elements) < 3:
            raise ValueError(f"fewer than 3 placed elements (missing {', '.join(lay.missing) or 'none'})")
        vb = lay.vent_bearing()
        if vb is None:
            raise ValueError("the vent has no position")
        p = conf.processing
        key = f"array:{arr.id}"
        at, _ = self.store.cursor(key)
        limit = now - timedelta(seconds=p.lag_s)
        b0 = floor_to(at or limit - timedelta(seconds=FIRST_S), p.step_s)
        b0 = max(b0, floor_to(limit - timedelta(seconds=CATCH_UP_S), p.step_s))
        made = 0
        length = BLOCK_S
        while (limit - b0).total_seconds() >= p.window_s:
            b1 = min(b0 + timedelta(seconds=length), limit)
            nxt, found, extend = self.block(conf, arr, lay, vb, b0, b1, b1 >= limit)
            made += found
            if extend and length < MAX_BLOCK_S and b1 < limit:
                length *= 2
                continue
            length = BLOCK_S
            if nxt <= b0:
                break
            b0 = nxt
            self.store.set_cursor(key, b0)
            st.processed_to = b0
        st.processed_to = b0
        return made

    def block(
        self,
        conf: VolcanoConf,
        arr: ArrayConf,
        lay: Layout,
        vb: tuple[float, float],
        b0: datetime,
        b1: datetime,
        at_edge: bool,
    ) -> tuple[datetime, int, bool]:
        """Process [b0, b1): (where the next block starts, detections made, whether to retry a longer block)."""
        p, c = conf.processing, conf.criteria
        geo = lay.geo
        sids = [e.sid for e in lay.elements]
        ctx = ArrayContext(geo, tuple(sids), vb[0], vb[1])
        got = self.waves.fetch(sids, b0, b1, ctx)
        have = [s for s in sids if s in got]
        step = timedelta(seconds=p.step_s)
        span = (b1 - b0).total_seconds()
        if len(have) < 3:
            # No usable data: move on once the gap is behind the lag, so a dead array does not stall.
            return (b1 if not at_edge else b0), 0, False
        if have != sids:
            idx = [sids.index(s) for s in have]
            from .array import Geometry

            geo = Geometry(geo.lon, geo.lat, geo.x[idx], geo.y[idx])
        rate = got[have[0]].rate
        n = min(len(got[s].samples) for s in have)
        traces = np.vstack([got[s].samples[:n] for s in have])
        lo_v = c.velocity_m_s[0]
        wins, filt = sliding(traces, rate, geo, p.window_s, p.step_s, p.band_hz, c.velocity_m_s[1], lo_v)
        if not wins:
            return b0, 0, False
        rows = []
        for w in wins:
            t = b0 + timedelta(seconds=w.offset_s + w.length_s / 2)
            e = w.est
            rows.append(
                WindowRow(
                    arr.id,
                    t,
                    None if e is None else round(e.baz_deg, 2),
                    None if e is None else round(min(e.velocity_m_s, 99999.0), 1),
                    None if e is None else round(e.correlation, 3),
                    None if e is None else round(e.residual_s, 4),
                    round(w.rms, 5),
                    round(w.peak, 5),
                )
            )
        self.store.put_windows(rows)
        nxt = b0 + step * len(wins)
        gs = groups(wins, vb[0], c)
        pending = open_at_end(gs, span, c)
        if pending is not None:
            if pending.start_s <= 0 and not at_edge:
                return b0, 0, True
            gs = gs[:-1]
            nxt = min(nxt, floor_to(b0 + timedelta(seconds=pending.start_s), p.step_s))
        made = 0
        for g in gs:
            d = describe(g, filt, rate, geo, b0, vb[0], vb[1], c)
            if d is None:
                continue
            asr, pv = self.asr(arr, ctx, d.peak_pa, d.origin, d.onset + timedelta(seconds=d.duration_s), p.band_hz)
            row = DetectionRow(
                id=f"{arr.id}-{d.onset:%Y%m%dT%H%M%S}",
                volcano=conf.volcano,
                array_id=arr.id,
                kind=d.kind,
                onset=d.onset,
                origin=d.origin,
                duration_s=d.duration_s,
                baz_deg=d.baz_deg,
                baz_dev_deg=d.baz_dev_deg,
                velocity_m_s=d.velocity_m_s,
                correlation=d.correlation,
                peak_pa=d.peak_pa,
                reduced_pa=d.reduced_pa,
                distance_km=d.distance_km,
                asr=asr,
                seismic_um_s=pv,
                simulated=self.waves.simulated,
            )
            old = self.store.detection(row.id)
            self.store.put_detection(row)
            made += 1
            if row.kind == "explosion" and self.report is not None and (old is None or not old.catalogue):
                try:
                    action, eid = self.report(row, conf)
                except Exception as e:  # the catalogue may refuse or be down; the detection is kept either way
                    LOG.warning("detection %s not reported: %s", row.id, e)
                    action, eid = "failed", None
                self.store.set_detection_event(row.id, eid, action)
        return (nxt if at_edge else max(nxt, b0 + step)), made, False

    def asr(
        self,
        arr: ArrayConf,
        ctx: ArrayContext,
        peak_pa: float,
        start: datetime,
        end: datetime,
        band: tuple[float, float],
    ) -> tuple[float | None, float | None]:
        """The acoustic-seismic ratio on the array's seismic channel over the arrival, when it has one."""
        if not arr.seismic:
            return None, None
        t0, t1 = start - timedelta(seconds=5), end + timedelta(seconds=5)
        try:
            got = self.waves.fetch([arr.seismic], t0, t1, ctx).get(arr.seismic)
        except Exception as e:  # no seismic data: no ratio
            LOG.info("no seismic data for %s: %s", arr.seismic, e)
            return None, None
        if got is None:
            return None, None
        return acoustic_seismic_ratio(peak_pa, bandpass(got.samples, got.rate, band))


class CameraProcessor:
    """Runs every enabled camera forward over its new stills."""

    MAX_STILLS = 200

    def __init__(self, store: Store, images: ImageSource) -> None:
        self.store, self.images = store, images
        self._prev: dict[str, tuple[str, Frame]] = {}
        self.errors: dict[str, str] = {}

    def run(self, now: datetime) -> int:
        """Every enabled camera; returns the stills processed."""
        n = 0
        for cam in self.store.cameras():
            if not cam.enabled:
                continue
            try:
                n += self.process(cam, now)
                self.errors.pop(cam.sid, None)
            except Exception as e:  # one camera's failure leaves the others running
                self.errors[cam.sid] = str(e)[:300]
                LOG.warning("camera %s not processed: %s", cam.sid, e)
        return n

    def process(self, cam: Camera, now: datetime) -> int:
        """The camera's stills since its cursor."""
        key = f"camera:{cam.sid}"
        at, extra = self.store.cursor(key)
        start = at or now - timedelta(seconds=FIRST_S)
        stills = self.images.stills(cam.sid, start, now, self.MAX_STILLS)
        prof_at = datetime.fromisoformat(extra["profile_at"]) if extra.get("profile_at") else None
        prev = self._prev.get(cam.sid)
        for s in stills:
            f = self.images.frame(cam.sid, s.sha256, cam.thermal)
            self.detect(cam, s.t, f, prev[1] if prev else None)
            if cam.baseline is not None and (
                prof_at is None or s.t - prof_at >= timedelta(minutes=cam.profile_every_min)
            ):
                m = metres_per_pixel(f.shape[1], cam.distance_m, cam.hfov_deg)
                p = profile(f, cam.baseline, m, cam.sky == "bright")
                if p.quality >= MIN_PROFILE_QUALITY:
                    self.store.put_profile(
                        ProfileRow(cam.sid, s.t, p.x_m, p.h_m, p.height_m, p.area_m2, p.volume_m3, p.quality, s.sha256)
                    )
                    prof_at = s.t
            prev = (s.sha256, f)
            self.store.set_cursor(key, s.t, {"profile_at": prof_at.isoformat() if prof_at else None})
        if prev is not None:
            self._prev[cam.sid] = prev
        return len(stills)

    def detect(self, cam: Camera, t: datetime, f: Frame, prev: Frame | None) -> None:
        """Rockfall and incandescence in each region of one still."""
        for roi, _ in cam.rois:
            if roi.kind == "rockfall":
                if prev is None:
                    continue
                v = changed_fraction(prev, f, roi, cam.levels.change)
                hit = v >= cam.levels.min_changed
            else:
                v = float(hot_pixels(f, roi, cam.levels.glow))
                hit = v >= cam.levels.min_hot_px
            if hit:
                self.store.put_camera_detection(
                    CameraDetection(
                        f"{cam.sid}|{roi.id}|{t:%Y%m%dT%H%M%S}", cam.sid, cam.volcano, t, roi.id, roi.kind, round(v, 5)
                    )
                )


def link(
    store: Store,
    cams: list[Camera],
    list_events: Callable[[str, datetime, datetime], list[dict[str, Any]]],
    now: datetime,
    hours: float = 6,
) -> int:
    """Link unlinked rockfall detections of the last hours to the nearest seismic event within the camera's window."""
    by_sid = {c.sid: c for c in cams}
    start = now - timedelta(hours=hours)
    todo = [d for d in store.camera_detections(start, now, unlinked=True) if d.kind == "rockfall" and d.sid in by_sid]
    if not todo:
        return 0
    n = 0
    for vid in sorted({d.volcano for d in todo}):
        w = max(by_sid[d.sid].link_window_s for d in todo if d.volcano == vid)
        events = list_events(vid, start - timedelta(seconds=w), now + timedelta(seconds=w))
        times = [(datetime.fromisoformat(str(e["time"]).replace("Z", "+00:00")), e) for e in events]
        for d in todo:
            if d.volcano != vid:
                continue
            win = by_sid[d.sid].link_window_s
            near = [(abs((t - d.t).total_seconds()), e) for t, e in times if abs((t - d.t).total_seconds()) <= win]
            if near:
                _, e = min(near, key=lambda x: x[0])
                store.link_camera_detection(d.id, str(e["id"]), str(e.get("type") or ""))
                n += 1
    return n
