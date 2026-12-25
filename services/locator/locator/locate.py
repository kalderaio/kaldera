"""Locating one event: picks and stations in, the origin and arrivals the catalogue takes out."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import numpy as np

from .geometry import Frame, Station, azimuth_deg, azimuthal_gap
from .grid import Observations, ellipse, search
from .velocity import Homogeneous

METHOD = "grid-l2-homogeneous-v1"
MIN_STATIONS = 3
MIN_PHASES = 4
SIGMA = {"P": 0.05, "S": 0.1}
OUTLIER_S = 1.0
EDGE_KM = 0.1  # a solution this close to the search volume's floor or rim is not a minimum


@dataclass(frozen=True)
class Pick:
    """A phase pick: the station (NET_STA), its SID, the phase and the time."""

    station: str
    sid: str
    phase: str
    time: datetime
    sigma: float | None = None


@dataclass(frozen=True)
class Settings:
    """A volcano's location settings, from GET /v1/volcanoes (its "location")."""

    summit_lat: float
    summit_lon: float
    summit_elevation_m: float
    vp_km_s: float = 2.5
    vp_vs: float = 1.73
    radius_km: float = 10.0
    max_depth_km: float = 15.0

    @staticmethod
    def from_volcano(v: dict[str, Any]) -> Settings | None:
        """The settings, or None when the volcano has no location configuration."""
        loc = v.get("location") or {}
        s = loc.get("summit") or {}
        if "lat" not in s or "lon" not in s:
            return None
        return Settings(
            summit_lat=float(s["lat"]),
            summit_lon=float(s["lon"]),
            summit_elevation_m=float(s.get("elevation_m", 0)),
            vp_km_s=float(loc.get("vp_km_s", 2.5)),
            vp_vs=float(loc.get("vp_vs", 1.73)),
            radius_km=float(loc.get("radius_km", 10)),
            max_depth_km=float(loc.get("max_depth_km", 15)),
        )


def usable(picks: list[Pick], stations: dict[str, Station]) -> list[Pick]:
    """The P and S picks on known stations, one per station and phase."""
    seen: set[tuple[str, str]] = set()
    out = []
    for p in sorted(picks, key=lambda p: p.time):
        if p.phase in ("P", "S") and p.station in stations and (p.station, p.phase) not in seen:
            seen.add((p.station, p.phase))
            out.append(p)
    return out


def enough(picks: list[Pick]) -> bool:
    """At least MIN_PHASES phases on at least MIN_STATIONS stations."""
    return len(picks) >= MIN_PHASES and len({p.station for p in picks}) >= MIN_STATIONS


def on_edge(xyz: np.ndarray, settings: Settings) -> bool:
    """Whether a solution lies on the search volume's floor or rim (the summit's height is a real surface, not an
    edge: shallow and surface events belong there)."""
    floor = -settings.max_depth_km
    return float(xyz[2]) <= floor + EDGE_KM or float(np.hypot(xyz[0], xyz[1])) >= settings.radius_km - EDGE_KM


def locate(picks: list[Pick], stations: dict[str, Station], settings: Settings) -> dict[str, Any] | None:
    """The origin and arrivals for PUT /v1/events/{id}/origin (without based_on_version), or None when the picks
    cannot constrain a location."""
    use = usable(picks, stations)
    if not enough(use):
        return None
    frame = Frame(settings.summit_lat, settings.summit_lon)
    model = Homogeneous(settings.vp_km_s, settings.vp_vs)
    ref = min(p.time for p in use)
    dropped: list[Pick] = []
    for _attempt in range(2):
        obs = Observations(
            xyz=np.array(
                [
                    frame.to_local(
                        stations[p.station].latitude, stations[p.station].longitude, stations[p.station].elevation_m
                    )
                    for p in use
                ]
            ),
            phase=[p.phase for p in use],
            t=np.array([(p.time - ref).total_seconds() for p in use]),
            sigma=np.array([p.sigma or SIGMA[p.phase] for p in use]),
        )
        sol = search(obs, model, settings.radius_km, settings.summit_elevation_m / 1000, -settings.max_depth_km)
        dist = np.linalg.norm(obs.xyz - sol.xyz[None, :], axis=1)
        tt = np.array([d / model.speed(ph) for d, ph in zip(dist, obs.phase, strict=True)])
        res = obs.t - sol.t0 - tt
        worst = int(np.argmax(np.abs(res)))
        if abs(res[worst]) <= OUTLIER_S or _attempt == 1:
            break
        rest = use[:worst] + use[worst + 1 :]
        if not enough(rest):
            break
        dropped.append(use[worst])
        use = rest
    if on_edge(sol.xyz, settings):
        return None  # the misfit keeps falling outside the volume: the picks do not fit a source in it
    lat, lon = frame.to_geo(float(sol.xyz[0]), float(sol.xyz[1]))
    major, minor, az = ellipse(sol.cov)
    epi = obs.xyz[:, :2] - sol.xyz[None, :2]
    epi_km = np.linalg.norm(epi, axis=1)
    azimuths = [azimuth_deg(float(dx), float(dy)) for dx, dy in epi]
    by_station = {p.station: (float(epi_km[i]), azimuths[i]) for i, p in enumerate(use)}
    arrivals = [
        {
            "sid": p.sid,
            "phase": p.phase,
            "residual_s": round(float(res[i]), 4),
            "distance_km": round(float(epi_km[i]), 3),
            "azimuth_deg": round(azimuths[i], 1),
            "weight": 1.0,
        }
        for i, p in enumerate(use)
    ]
    for p in dropped:  # kept, with weight 0, so analysts see what was rejected
        st = stations[p.station]
        x, y, _ = frame.to_local(st.latitude, st.longitude, st.elevation_m)
        dx, dy = x - float(sol.xyz[0]), y - float(sol.xyz[1])
        arrivals.append(
            {
                "sid": p.sid,
                "phase": p.phase,
                "residual_s": 0.0,
                "distance_km": round(math.hypot(dx, dy), 3),
                "azimuth_deg": round(azimuth_deg(dx, dy), 1),
                "weight": 0.0,
            }
        )
    origin_time = ref + timedelta(seconds=sol.t0)
    return {
        "origin": {
            "method": METHOD,
            "time": origin_time.isoformat().replace("+00:00", "Z"),
            "latitude": round(lat, 6),
            "longitude": round(lon, 6),
            "depth_km": round(-float(sol.xyz[2]), 3),
            "depth_type": "from location",
            "semi_major_km": round(major, 3),
            "semi_minor_km": round(minor, 3),
            "azimuth_deg": round(az, 1),
            "depth_uncertainty_km": round(float(np.sqrt(max(sol.cov[2, 2], 0))), 3),
            "time_uncertainty_s": round(float(np.sqrt(1 / np.sum(1 / obs.sigma**2))), 4),
            "rms_s": round(float(np.sqrt(np.mean(res**2))), 4),
            "azimuthal_gap_deg": round(azimuthal_gap(list({k: v[1] for k, v in by_station.items()}.values())), 1),
            "used_phase_count": len(use),
            "used_station_count": len(by_station),
            "min_distance_km": round(min(v[0] for v in by_station.values()), 3),
            "earth_model": model.name(),
            "evaluation_mode": "automatic",
            "evaluation_status": "preliminary",
        },
        "arrivals": arrivals,
    }
