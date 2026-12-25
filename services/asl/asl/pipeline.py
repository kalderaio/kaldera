"""Computing a volcano's windows: amplitudes per station, a located source per window (ASL on), and reduced
displacement per station and minute (DR on), stored and published as the stations' derived DR streams.

DR uses the distance to that minute's located source when the window was located inside the grid, else to the
summit. Derived streams are published only for stations whose DR streams are registered (location DR, channels UXB
for body waves and UXS for surface waves, in units of 0.01 cm²)."""

from __future__ import annotations

import logging
import math
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

import numpy as np

from .amplitude import dr_body, dr_surface, window_rms
from .geo import Array, GridNodes, StationPos, distances, make_grid, slant, to_geo, to_local
from .locate import Fit, locate, log_spreading
from .settings import Tuning
from .store import DrRow, Location, Store
from .waves import Source

LOG = logging.getLogger("asl.pipeline")
DR_LOC, DR_BODY, DR_SURFACE = "DR", "UXB", "UXS"
DR_GAIN = 100.0
MODEL_TTL_S = 600.0
MAX_WINDOWS = 240


def dr_sid(station: str, channel: str) -> str:
    """The SID of a station's DR stream."""
    net, sta = station.split(".")
    return f"FDSN:{net}_{sta}_{DR_LOC}_{channel[0]}_{channel[1]}_{channel[2]}"


def utc(t: float) -> datetime:
    """Unix seconds as a UTC datetime."""
    return datetime.fromtimestamp(t, tz=timezone.utc)


@dataclass
class Model:
    """A volcano's stations, grid and spreading terms, kept while the settings and stations stay the same."""

    signature: str
    stations: list[StationPos]
    grid: GridNodes
    log_g: Array
    site: Array
    built: float

    @property
    def codes(self) -> list[str]:
        """Station codes, in column order."""
        return [s.code for s in self.stations]


def build_model(tune: Tuning, source: Source) -> Model | None:
    """The volcano's model, or None without a summit or stations."""
    if tune.summit is None:
        return None
    metas = source.stations(list(tune.stations), tune.channel)
    stations = [StationPos(m.code, m.lat, m.lon, m.elevation_m, *to_local(m.lat, m.lon, tune.summit)) for m in metas]
    if not stations:
        return None
    grid = make_grid(tune, stations, source.terrain(tune.volcano))
    log_g = log_spreading(distances(grid, stations), tune.spreading, tune.attenuation_per_m)
    site = np.array([tune.site(s.code) for s in stations])
    return Model(tune.signature, stations, grid, log_g, site, time.monotonic())


class Publisher:
    """Appends DR samples to the stations' derived streams that are registered (the list re-read every ten minutes)."""

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client
        self._have: tuple[float, set[str]] = (0.0, set())

    def registered(self) -> set[str]:
        """NET.STA of stations with both DR streams."""
        at, have = self._have
        if time.monotonic() - at < MODEL_TTL_S:
            return have
        from kaldera import NoDataError

        try:
            inv = self.client.get_stations(level="channel", location=DR_LOC, channel=f"{DR_BODY},{DR_SURFACE}")
            got: dict[str, set[str]] = {}
            for n in inv:
                for s in n:
                    for c in s:
                        got.setdefault(f"{n.code}.{s.code}", set()).add(c.code)
            have = {k for k, v in got.items() if {DR_BODY, DR_SURFACE} <= v}
        except NoDataError:
            have = set()
        self._have = (time.monotonic(), have)
        return have

    def publish(self, station: str, channel: str, start: float, values: list[float]) -> None:
        """One run of consecutive minutes."""
        self.client.append(dr_sid(station, channel), utc(start), 1 / 60, [round(v * DR_GAIN) for v in values])


def runs(minutes: Array, values: Array) -> list[tuple[float, list[float]]]:
    """Consecutive minutes with values, as (first minute, values)."""
    out: list[tuple[float, list[float]]] = []
    cur: list[float] = []
    first = 0.0
    prev = None
    for m, v in zip(minutes, values, strict=True):
        if not math.isfinite(v) or (prev is not None and m - prev != 60 and cur):
            if cur:
                out.append((first, cur))
            cur = []
        if math.isfinite(v):
            if not cur:
                first = float(m)
            cur.append(float(v))
        prev = m
    if cur:
        out.append((first, cur))
    return out


class Pipeline:
    """Computes windows for any volcano; models are cached per volcano."""

    def __init__(self, store: Store, source: Source, publisher: Publisher | None = None) -> None:
        self.store = store
        self.source = source
        self.publisher = publisher
        self._models: dict[str, Model] = {}
        self._lock = threading.Lock()

    def model(self, tune: Tuning) -> Model | None:
        """The volcano's model, rebuilt when the settings change or every ten minutes."""
        with self._lock:
            m = self._models.get(tune.volcano)
        if m is not None and m.signature == tune.signature and time.monotonic() - m.built < MODEL_TTL_S:
            if np.allclose(m.site, [tune.site(c) for c in m.codes]):
                return m
            m.site = np.array([tune.site(c) for c in m.codes])
            return m
        m = build_model(tune, self.source)
        with self._lock:
            if m is None:
                self._models.pop(tune.volcano, None)
            else:
                self._models[tune.volcano] = m
        return m

    def compute(self, tune: Tuning, start: float, end: float) -> dict[str, int]:
        """Windows starting in [start, end) (Unix seconds); returns how many were located and DR minutes stored."""
        stats = {"windows": 0, "located": 0, "dr_minutes": 0, "published": 0}
        model = self.model(tune) if tune.active else None
        if model is None or end <= start:
            return stats
        span = max(tune.window_s, 60)
        motion = self.source.motion(model.codes, tune.channel, tune.band_hz, start, end + span)
        fits: list[tuple[float, Fit]] = []
        if tune.enabled:
            step = tune.step_s
            first = math.ceil(start / step) * step
            for c0 in range(int(first), int(end), step * MAX_WINDOWS):
                starts = np.arange(c0, min(c0 + step * MAX_WINDOWS, end), step, dtype=np.float64)
                if starts.size == 0:
                    continue
                amps = np.full((starts.size, len(model.codes)), np.nan)
                for j, code in enumerate(model.codes):
                    m = motion.get(code)
                    if m is not None:
                        amps[:, j] = window_rms(m.velocity, m.start, m.rate, starts, tune.window_s) * 1e6
                rows = []
                for t, fit, a in zip(
                    starts, locate(amps, model.log_g, model.grid, model.site, tune.min_stations), amps, strict=True
                ):
                    stats["windows"] += 1
                    if fit is None:
                        continue
                    fits.append((float(t), fit))
                    lat, lon = to_geo(fit.e, fit.n, tune.summit)  # type: ignore[arg-type]
                    seen = {
                        c: round(float(x), 4) for c, x in zip(model.codes, a, strict=True) if math.isfinite(x) and x > 0
                    }
                    rows.append(
                        Location(
                            tune.volcano, utc(float(t)), tune.window_s, lat, lon, fit.e, fit.n, fit.z, fit.a0,
                            fit.misfit, fit.stations, fit.semi_major_m, fit.semi_minor_m, fit.azimuth_deg,
                            fit.at_edge, tune.signature, seen,
                        )
                    )  # fmt: skip
                self.store.put_locations(rows)
                stats["located"] += len(rows)
        if tune.dr.enabled:
            stats["dr_minutes"], stats["published"] = self._dr(tune, model, motion, fits, start, end)
        return stats

    def _dr(
        self,
        tune: Tuning,
        model: Model,
        motion: dict[str, Any],
        fits: list[tuple[float, Fit]],
        start: float,
        end: float,
    ) -> tuple[int, int]:
        assert tune.summit is not None
        minutes = np.arange(math.ceil(start / 60) * 60, end, 60, dtype=np.float64)
        if minutes.size == 0:
            return 0, 0
        speed, freq = tune.speed_km_s * 1000.0, tune.centre_hz
        times = np.array([t for t, _ in fits])
        inside = [f for _, f in fits]
        rows: list[DrRow] = []
        have = self.publisher.registered() if self.publisher else set()
        published = 0
        for s in model.stations:
            m = motion.get(s.code)
            if m is None:
                continue
            amp = window_rms(m.displacement, m.start, m.rate, minutes, 60.0)
            body = np.full(minutes.size, np.nan)
            surf = np.full(minutes.size, np.nan)
            for k, t in enumerate(minutes):
                if not math.isfinite(amp[k]):
                    continue
                src = self._source_at(times, inside, float(t), tune.step_s)
                r = slant(src.e, src.n, src.z, s) if src else slant(0.0, 0.0, tune.summit.elevation_m, s)
                body[k], surf[k] = dr_body(float(amp[k]), r), dr_surface(float(amp[k]), r, speed, freq)
                rows.append(DrRow(tune.volcano, s.code, utc(float(t)), body[k], surf[k], r, src is not None))
            if self.publisher and s.code in have:
                for ch, vals in ((DR_BODY, body), (DR_SURFACE, surf)):
                    for first, run in runs(minutes, vals):
                        self.publisher.publish(s.code, ch, first, run)
                        published += len(run)
        self.store.put_dr(rows)
        return len(rows), published

    @staticmethod
    def _source_at(times: Array, fits: list[Fit], t: float, step: int) -> Fit | None:
        """The located window covering minute t (the latest starting at or before it, within one step), when inside
        the grid."""
        if times.size == 0:
            return None
        i = int(np.searchsorted(times, t, side="right")) - 1
        if i < 0 or t - times[i] >= max(step, 60):
            return None
        f = fits[i]
        return None if f.at_edge else f


def live(
    pipeline: Pipeline,
    tunings: Callable[[], dict[str, Tuning]],
    state_path: str,
    leader: Any = None,  # noqa: ANN401 (kaldera.lease.Leader)
    progress: Callable[[], None] = lambda: None,
) -> None:
    """Every active volcano's minutes forever, lag_s after they end, resuming from the saved state."""
    from kaldera.runtime import run_minutes

    def jobs() -> dict[str, int]:
        return {v: max(t.lag_s, t.window_s) for v, t in tunings().items() if t.active}

    def one(vid: str, start: float, end: float) -> None:
        t = tunings().get(vid)
        if t is None or not t.active:
            return
        try:
            out = pipeline.compute(t, start, end)
        except OSError:
            raise
        except Exception as e:
            LOG.exception("%s: computing failed", vid)
            raise OSError(str(e)) from e
        LOG.info("%s %s..%s: %s", vid, utc(start).isoformat(), utc(end).isoformat(), out)

    run_minutes(jobs, one, state_path, leader, progress)
