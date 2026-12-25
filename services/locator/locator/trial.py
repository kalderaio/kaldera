"""Locating one event as an analyst asks, storing nothing: picks turned on or off and weighted, a velocity model of
the volcano's, and a free or fixed depth. The result is shaped as PUT /v1/events/{id}/origin takes it, with every
pick's residual (those turned off too) and the options it was computed with."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import numpy as np

from .config import HOMOGENEOUS, Volcano
from .geometry import Frame, Station, azimuth_deg, azimuthal_gap
from .grid import Observations, ellipse, search
from .locate import METHOD, SIGMA, Pick, enough, on_edge, usable
from .nonlinloc import Locator, network, origin_from, poor
from .velocity import Homogeneous

MAX_WEIGHT = 10.0


class TrialError(ValueError):
    """The request cannot be located: too few picks on, an unknown model, or NonLinLoc found no solution."""


@dataclass(frozen=True)
class Options:
    """A velocity model by name (None: the volcano's own method) and a fixed depth in km below sea level."""

    model: str | None = None
    depth_km: float | None = None


def weights_of(picks: list[Pick], weight: dict[tuple[str, str], float]) -> dict[tuple[str, str], float]:
    """Each pick's weight, 1 unless given; ValueError outside 0 to MAX_WEIGHT."""
    out = {}
    for p in picks:
        w = float(weight.get((p.station, p.phase), 1.0))
        if not (0 <= w <= MAX_WEIGHT) or math.isnan(w):
            raise TrialError(f"weight of {p.sid} {p.phase} must be 0 to {MAX_WEIGHT:g}")
        out[(p.station, p.phase)] = w
    return out


def locate_trial(
    v: Volcano,
    picks: list[Pick],
    weight: dict[tuple[str, str], float],
    stations: dict[str, Station],
    options: Options,
    nll: Locator | None,
) -> dict[str, Any]:
    """The origin, every pick's arrival, the options used and any warnings. TrialError when it cannot be located."""
    try:
        vv = v.in_model(options.model)
    except ValueError as e:
        raise TrialError(str(e)) from e
    s = vv.settings
    if options.depth_km is not None and not (-s.summit_elevation_m / 1000 <= options.depth_km < s.max_depth_km):
        raise TrialError(f"a fixed depth must be between the summit and {s.max_depth_km:g} km")
    reach = network(vv, stations) if vv.nonlinloc else stations
    use = usable(picks, reach)
    w = weights_of(use, weight)
    if not enough([p for p in use if w[(p.station, p.phase)] > 0]):
        raise TrialError("needs at least 4 phases on 3 stations turned on, on stations the locator knows")
    if vv.nonlinloc:
        if nll is None:
            raise TrialError("NonLinLoc is not available")
        out = _nonlinloc(vv, use, w, stations, options, nll)
    else:
        out = _homogeneous(vv, use, w, stations, options)
    o = out["origin"]
    if options.depth_km is not None:
        o["depth_type"], o["depth_uncertainty_km"] = "operator assigned", None
    out["options"] = {
        "model": vv.model.name if vv.nonlinloc and vv.model else HOMOGENEOUS,
        "depth_km": options.depth_km,
        "weights": [
            {"sid": p.sid, "phase": p.phase, "weight": w[(p.station, p.phase)]}
            for p in use
            if w[(p.station, p.phase)] != 1.0
        ],
    }
    return out


def _arrival(p: Pick, residual: float, dist: float, az: float, w: float, used: bool) -> dict[str, Any]:
    return {
        "sid": p.sid,
        "phase": p.phase,
        "residual_s": round(residual, 4),
        "distance_km": round(dist, 3),
        "azimuth_deg": round(az, 1),
        "weight": round(w, 4) if used else 0.0,
    }


def _nonlinloc(
    v: Volcano, use: list[Pick], w: dict[tuple[str, str], float], stations: dict[str, Station], o: Options, nll: Locator
) -> dict[str, Any]:
    hyps = nll.run_nlloc(v, [use], stations, weights=w, depth_km=o.depth_km)
    if not hyps or hyps[0].status != "LOCATED" or hyps[0].time is None:
        msg = f"{hyps[0].status}: {hyps[0].message}" if hyps else "no hypocentre"
        raise TrialError(f"NonLinLoc did not locate the event ({msg})")
    h = hyps[0]
    out = origin_from(h, use, network(v, stations), v)
    by_phase = {(ph.station, ph.phase): ph for ph in h.phases}
    frame = Frame(h.latitude, h.longitude)
    arrivals = []
    for p, a in zip(use, out["arrivals"], strict=True):
        ph = by_phase.get((p.station, p.phase))
        st = stations[p.station]
        x, y, _ = frame.to_local(st.latitude, st.longitude, st.elevation_m)
        on = w[(p.station, p.phase)] > 0
        arrivals.append(_arrival(p, ph.residual_s if ph else 0.0, math.hypot(x, y), azimuth_deg(x, y), a["weight"], on))
    out["arrivals"] = arrivals
    out["warnings"] = ["poor"] if poor(h, v) else []
    return out


def _homogeneous(
    v: Volcano, use: list[Pick], w: dict[tuple[str, str], float], stations: dict[str, Station], o: Options
) -> dict[str, Any]:
    s = v.settings
    frame = Frame(s.summit_lat, s.summit_lon)
    model = Homogeneous(s.vp_km_s, s.vp_vs)
    on = [p for p in use if w[(p.station, p.phase)] > 0]
    ref = min(p.time for p in on)

    def xyz(p: Pick) -> tuple[float, float, float]:
        st = stations[p.station]
        return frame.to_local(st.latitude, st.longitude, st.elevation_m)

    obs = Observations(
        xyz=np.array([xyz(p) for p in on]),
        phase=[p.phase for p in on],
        t=np.array([(p.time - ref).total_seconds() for p in on]),
        sigma=np.array([(p.sigma or SIGMA[p.phase]) / math.sqrt(w[(p.station, p.phase)]) for p in on]),
    )
    top, bottom = s.summit_elevation_m / 1000, -s.max_depth_km
    if o.depth_km is not None:
        top = bottom = -o.depth_km
    sol = search(obs, model, s.radius_km, top, bottom)
    lat, lon = frame.to_geo(float(sol.xyz[0]), float(sol.xyz[1]))
    arrivals, residuals, by_station = [], [], {}
    for p in use:
        x, y, z = xyz(p)
        dx, dy = x - float(sol.xyz[0]), y - float(sol.xyz[1])
        dist = math.dist((x, y, z), (float(sol.xyz[0]), float(sol.xyz[1]), float(sol.xyz[2])))
        res = (p.time - ref).total_seconds() - sol.t0 - dist / model.speed(p.phase)
        used = w[(p.station, p.phase)] > 0
        if used:
            residuals.append(res)
            by_station[p.station] = (math.hypot(dx, dy), azimuth_deg(dx, dy))
        arrivals.append(_arrival(p, res, math.hypot(dx, dy), azimuth_deg(dx, dy), w[(p.station, p.phase)], used))
    major, minor, az = ellipse(sol.cov)
    origin = {
        "method": METHOD,
        "time": (ref + timedelta(seconds=sol.t0)).isoformat().replace("+00:00", "Z"),
        "latitude": round(lat, 6),
        "longitude": round(lon, 6),
        "depth_km": round(-float(sol.xyz[2]), 3),
        "depth_type": "from location",
        "semi_major_km": round(major, 3),
        "semi_minor_km": round(minor, 3),
        "azimuth_deg": round(az, 1),
        "depth_uncertainty_km": round(float(np.sqrt(max(sol.cov[2, 2], 0))), 3),
        "time_uncertainty_s": round(float(np.sqrt(1 / np.sum(1 / obs.sigma**2))), 4),
        "rms_s": round(float(np.sqrt(np.mean(np.square(residuals)))), 4),
        "azimuthal_gap_deg": round(azimuthal_gap([a for _, a in by_station.values()]), 1),
        "used_phase_count": len(on),
        "used_station_count": len(by_station),
        "min_distance_km": round(min(d for d, _ in by_station.values()), 3),
        "earth_model": model.name(),
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
    }
    edge = o.depth_km is None and on_edge(sol.xyz, s)
    return {"origin": origin, "arrivals": arrivals, "warnings": ["poor"] if edge else []}
