"""One run: the event's preferred origin, the volcano's stations and model, Green's functions, the inversion, the
moment tensor posted to the event and the fits kept for display."""

from __future__ import annotations

import logging
import math
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from . import decompose
from .greens import VERSION
from .invert import Solution, Station, invert
from .library import Library, Sampling
from .settings import Tuning
from .store import Fit, Run
from .waves import PAD_S, Source, StationMeta, bandpass, distance_azimuth, prepare

LOG = logging.getLogger("momenttensor.runner")
METHOD = "mt-wki-v1"
MAX_FIT_SAMPLES = 400


class RunError(Exception):
    """The run cannot produce a moment tensor; the message says why."""


@dataclass(frozen=True)
class Options:
    """What a run inverts with: the volcano's settings, overridden by the request."""

    inversion_type: str
    band_hz: tuple[float, float]
    stations: tuple[str, ...]
    model: str

    @staticmethod
    def of(run: Run, tune: Tuning) -> Options:
        """The run's options over the tuning."""
        o = run.options or {}
        band = o.get("band_hz") or tune.band_hz
        return Options(
            str(o.get("inversion_type") or tune.inversion_type),
            (float(band[0]), float(band[1])),
            tuple(o.get("stations") or tune.stations),
            str(o.get("model") or tune.model),
        )


def ts(v: str) -> datetime:
    """An RFC 3339 time."""
    t = datetime.fromisoformat(v.replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def rfc3339(t: datetime) -> str:
    """UTC, with milliseconds."""
    return t.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def surface_elevation_km(metas: list[StationMeta]) -> float:
    """Where the model's free surface is put: the stations' median elevation, to 100 m."""
    return round(float(np.median([m.elevation_m for m in metas])) / 100) / 10 if metas else 0.0


def _clean(x: float, digits: int = 4) -> float | None:
    return None if x is None or not math.isfinite(x) else round(float(x), digits)


def body(
    sol: Solution,
    stations: list[Station],
    origin_id: str,
    run_id: str,
    opts: Options,
    model_tag: str,
    automatic: bool,
    dt: float,
) -> dict[str, Any]:
    """The POST /v1/events/{id}/moment-tensors body."""
    d = decompose.decompose(sol.m)
    use = decompose.to_use(sol.m)
    scale = 10.0 ** math.floor(math.log10(d.m0))
    out: dict[str, Any] = {
        "origin_id": origin_id,
        "tensor": dict(
            zip(("mrr", "mtt", "mpp", "mrt", "mrp", "mtp"), (round(float(v / scale), 6) for v in use), strict=True)
        ),
        "scale": scale,
        "units": "N·m",
        "scalar_moment_nm": float(f"{d.m0:.6g}"),
        "mw": round(d.mw, 2),
        "double_couple": round(d.dc, 4),
        "clvd": round(d.clvd, 4),
        "iso": round(d.iso, 4),
        "nodal_plane_1": dict(zip(("strike", "dip", "rake"), d.plane1, strict=True)),
        "nodal_plane_2": dict(zip(("strike", "dip", "rake"), d.plane2, strict=True)),
        "p_axis": {**d.p, "length": float(f"{d.p['length']:.6g}")},
        "t_axis": {**d.t, "length": float(f"{d.t['length']:.6g}")},
        "n_axis": {**d.n, "length": float(f"{d.n['length']:.6g}")},
        "variance_reduction": round(sol.vr, 2),
        "misfit": round(sol.misfit, 4),
        "stations": [
            {
                "sid": st.sid,
                "components": st.components,
                "variance_reduction": _clean(vr, 2),
                "distance_km": round(st.distance_m / 1000, 3),
                "azimuth_deg": round(st.azimuth_deg, 2),
                "time_shift_s": round(s * dt, 3),
                "weight": round(st.weight, 3),
            }
            for st, vr, s in zip(stations, sol.station_vr, sol.shifts, strict=True)
        ],
        "band_hz": list(opts.band_hz),
        "greens_function_model": f"{model_tag}/{VERSION}",
        "inversion_type": sol.kind,
        "source_time_function": {"type": "triangle", "duration_s": round(2 * dt, 4)},
        "run_id": run_id,
        "method": METHOD,
        "evaluation_mode": "automatic" if automatic else "manual",
        "evaluation_status": "preliminary",
    }
    u = sol.uncertainty
    if u:
        comps = np.abs(decompose.to_use(np.asarray(u["components"]))) / scale
        out["uncertainty"] = {
            "mw": round(float(u["mw"]), 3),  # type: ignore[arg-type]
            "components": [round(float(c), 6) for c in comps],
            "dc": round(float(u["dc"]), 4),  # type: ignore[arg-type]
        }
    return out


def fits(sol: Solution, stations: list[Station], origin_time: datetime, dt: float) -> list[Fit]:
    """Observed and synthetic per station and component, decimated to at most MAX_FIT_SAMPLES."""
    out = []
    for st, syn, s in zip(stations, sol.synthetics, sol.shifts, strict=True):
        nw = st.data.shape[1]
        step = max(1, math.ceil(nw / MAX_FIT_SAMPLES))
        for i, c in enumerate("ZRT"):
            if not st.present[i]:
                continue
            obs = st.data[i]
            den = float(obs @ obs)
            vr = 100 * (1 - float((obs - syn[i]) @ (obs - syn[i])) / den) if den > 0 else float("nan")
            out.append(
                Fit(
                    st.sid,
                    c,
                    origin_time,
                    1 / (dt * step),
                    [float(f"{v:.5g}") for v in obs[::step]],
                    [float(f"{v:.5g}") for v in syn[i][::step]],
                    round(vr, 2) if math.isfinite(vr) else float("nan"),
                    round(s * dt, 3),
                )
            )
    return out


@dataclass
class Outcome:
    """What a run produced."""

    body: dict[str, Any]
    fits: list[Fit]
    origin_id: str
    seconds: float


class Runner:
    """Runs inversions."""

    def __init__(self, source: Source, library: Library, touch: Callable[[], None] | None = None) -> None:
        self.source = source
        self.library = library
        self.touch = touch or (lambda: None)

    def run(self, run: Run, event: dict[str, Any], tune: Tuning) -> Outcome:
        """Invert the event's preferred origin; RunError when it cannot."""
        t_start = time.monotonic()
        origin = event.get("origin")
        if not origin:
            raise RunError("the event has no preferred origin")
        opts = Options.of(run, tune)
        if opts.inversion_type not in ("full", "deviatoric", "double_couple"):
            raise RunError(f"unknown inversion type {opts.inversion_type!r}")
        try:
            vm = tune.velocity_model(opts.model)
        except ValueError as e:
            raise RunError(str(e)) from e
        t0 = ts(origin["time"])
        lat, lon = float(origin["latitude"]), float(origin["longitude"])
        metas = []
        for m in self.source.stations(opts.stations, tune.channels, t0):
            dist, az, baz = distance_azimuth(lat, lon, m.latitude, m.longitude)
            if dist <= tune.max_distance_km * 1000:
                metas.append((m, dist, az, baz))
        if len(metas) < tune.min_stations:
            raise RunError(f"{len(metas)} stations within {tune.max_distance_km:g} km; at least {tune.min_stations}")
        samp = Sampling.for_band(opts.band_hz, tune.window_s)
        surface = surface_elevation_km([m for m, *_ in metas])
        earth = vm.earth(surface)
        depth_m = (float(origin["depth_km"]) + surface) * 1000
        stations: list[Station] = []
        mean_d = float(np.mean([d for _, d, _, _ in metas]))
        for m, dist, az, baz in sorted(metas, key=lambda x: x[1]):
            self.touch()
            try:
                st = self.source.waveforms(
                    m, tune.channels, t0 - timedelta(seconds=PAD_S), t0 + timedelta(seconds=tune.window_s + PAD_S)
                )
                inv = self.source.inventory(m, tune.channels, t0)
                data, inst = prepare(st, inv, t0, baz, opts.band_hz, samp.dt, tune.window_s)
            except Exception as e:  # any data or metadata problem drops the station only
                LOG.info("station %s not used: %s", m.code, e)
                continue
            g = self.library.at(earth, depth_m, dist, samp, tune.max_distance_km * 1000)
            g = bandpass(g, opts.band_hz, samp.dt)
            w = min(4.0, max(0.25, dist / mean_d))
            stations.append(Station(f"FDSN:{m.network}_{m.station}_{inst}", dist, az, data, g, w))
        if len(stations) < tune.min_stations:
            raise RunError(f"{len(stations)} stations with usable data; at least {tune.min_stations}")
        max_shift = round(min(tune.max_time_shift_s, 8.0) / samp.dt)
        sol = invert(stations, opts.inversion_type, samp.n_pre, max_shift)
        seconds = time.monotonic() - t_start
        b = body(sol, stations, str(origin.get("id") or ""), run.id, opts, vm.tag, run.automatic, samp.dt)
        return Outcome(b, fits(sol, stations, t0, samp.dt), str(origin.get("id") or ""), seconds)
