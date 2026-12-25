"""Relative relocation with GrowClust (Trugman and Shearer): differential times from the picks, refined by waveform
cross-correlation, for pairs of nearby events located with NonLinLoc in the same layered model."""

from __future__ import annotations

import logging
import math
import shutil
import tempfile
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np

from .config import Model, Relocation, Volcano
from .geometry import Frame, Station
from .grid import ellipse
from .locate import Pick
from .nonlinloc import ToolError, find_tools, network, run

LOG = logging.getLogger("locator")
MAD_TO_SIGMA = 1.4826


@dataclass
class Located:
    """An event with its absolute origin and picks."""

    id: str
    version: int
    time: datetime  # origin time
    latitude: float
    longitude: float
    depth_km: float
    picks: list[Pick]
    origin: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class DiffTime:
    """A differential travel time (event 1 minus event 2) on one station and phase, with its weight."""

    station: str
    phase: str
    dt_s: float
    cc: float
    correlated: bool = False


def positions(events: list[Located], frame: Frame) -> np.ndarray:
    """East, north (km from the summit) and depth (km) of each event."""
    out = []
    for e in events:
        x, y, _ = frame.to_local(e.latitude, e.longitude, 0)
        out.append((x, y, e.depth_km))
    return np.array(out).reshape(-1, 3)


def select_pairs(xyz: np.ndarray, max_km: float, max_neighbours: int) -> list[tuple[int, int]]:
    """Pairs (i < j) of events within max_km, each event keeping at most its max_neighbours nearest."""
    from scipy.spatial import cKDTree

    if len(xyz) < 2:
        return []
    tree = cKDTree(xyz)
    out: set[tuple[int, int]] = set()
    k = min(len(xyz), max_neighbours + 1)
    dist, idx = tree.query(xyz, k=k, distance_upper_bound=max_km)
    for i in range(len(xyz)):
        for d, j in zip(np.atleast_1d(dist[i]), np.atleast_1d(idx[i]), strict=True):
            if j != i and j < len(xyz) and math.isfinite(d):
                out.add((min(i, int(j)), max(i, int(j))))
    return sorted(out)


def catalogue_dt(a: Located, b: Located, cc: float) -> dict[tuple[str, str], DiffTime]:
    """Differential travel times from the picks the two events share (station and phase)."""
    pa = {(p.station, p.phase): p for p in a.picks if p.phase in ("P", "S")}
    out = {}
    for p in b.picks:
        q = pa.get((p.station, p.phase))
        if q is None:
            continue
        dt = (q.time - a.time).total_seconds() - (p.time - b.time).total_seconds()
        out[(p.station, p.phase)] = DiffTime(p.station, p.phase, dt, cc)
    return out


def lag(a: np.ndarray, b: np.ndarray, sampling_s: float, max_lag_s: float) -> tuple[float, float]:
    """The delay (s) of b relative to a, by normalised cross-correlation within ±max_lag_s, with sub-sample
    precision, and the correlation coefficient."""
    from obspy.signal.cross_correlation import correlate, xcorr_max

    shift = max(1, round(max_lag_s / sampling_s))
    cc = np.asarray(correlate(a, b, shift))
    s, value = xcorr_max(cc, abs_max=False)
    i = int(s) + shift
    frac = 0.0
    if 0 < i < len(cc) - 1:
        y0, y1, y2 = cc[i - 1], cc[i], cc[i + 1]
        den = y0 - 2 * y1 + y2
        if den < 0:
            frac = 0.5 * (y0 - y2) / den
    return -(float(s) + frac) * sampling_s, float(value)


WaveformFetch = Callable[[Located], dict[tuple[str, str], tuple[np.ndarray, datetime, float]]]
Progress = Callable[[str, int, int], None]  # stage (waveforms, correlating, relocating), done, total


def window(trace: tuple[np.ndarray, datetime, float], at: datetime, w: tuple[float, float]) -> np.ndarray | None:
    """Samples of (data, start, sampling) from at + w[0] to at + w[1], or None when not covered."""
    data, t0, dt = trace
    i0 = round(((at - t0).total_seconds() + w[0]) / dt)
    n = round((w[1] - w[0]) / dt) + 1
    if i0 < 0 or i0 + n > len(data):
        return None
    return data[i0 : i0 + n]


def correlate_pair(
    a: Located, b: Located, wa: dict[Any, Any], wb: dict[Any, Any], r: Relocation
) -> dict[tuple[str, str], DiffTime]:
    """Differential times refined by cross-correlating each common pick's window; only those reaching min_cc."""
    out = {}
    pa = {(p.station, p.phase): p for p in a.picks}
    for p in b.picks:
        key = (p.station, p.phase)
        q = pa.get(key)
        if q is None or key not in wa or key not in wb or wa[key][2] != wb[key][2]:
            continue
        w = r.p_window_s if p.phase == "P" else r.s_window_s
        x, y = window(wa[key], q.time, w), window(wb[key], p.time, w)
        if x is None or y is None or not x.any() or not y.any():
            continue
        delay, cc = lag(x, y, wa[key][2], r.max_lag_s)
        if cc >= r.min_cc and abs(delay) < r.max_lag_s:
            dt = (q.time - a.time).total_seconds() - (p.time + timedelta(seconds=delay) - b.time).total_seconds()
            out[key] = DiffTime(p.station, p.phase, dt, cc, correlated=True)
    return out


@dataclass
class Inputs:
    """GrowClust's input files' contents."""

    events: str
    stations: str
    xcor: str
    model: str
    control: str
    ids: dict[int, int]  # GrowClust event number to index in the event list
    aliases: dict[str, str]  # station code to GrowClust name


def datum_km(v: Volcano, stations: Iterable[Station]) -> float:
    """GrowClust's depths are below a datum at the highest station or the summit, with stations on it."""
    return max([v.settings.summit_elevation_m, *(s.elevation_m for s in stations)]) / 1000


def model_file(model: Model, datum: float, bottom: float) -> str:
    """The layered model as GrowClust's depth, Vp, Vs table (depth below the datum), interfaces repeated."""
    rows = []
    layers = model.layers
    for i, la in enumerate(layers):
        top = 0.0 if i == 0 else max(0.0, la.top_km + datum)
        nxt = layers[i + 1].top_km + datum if i + 1 < len(layers) else max(bottom, top + 1)
        if nxt <= 0:
            continue
        rows.append((max(top, 0.0), la.vp_km_s, la.vs_km_s))
        rows.append((nxt, la.vp_km_s, la.vs_km_s))
    return "".join(f"{z:8.3f} {vp:7.3f} {vs:7.3f}\n" for z, vp, vs in rows)


def write_inputs(
    v: Volcano,
    events: list[Located],
    stations: dict[str, Station],
    pairs: dict[tuple[int, int], dict[tuple[str, str], DiffTime]],
    datum: float,
    reach_km: float,
) -> Inputs:
    """GrowClust's event list, station list, differential times, model and control file."""
    assert v.model is not None
    r = v.relocation
    aliases = {code: f"S{i:04d}" for i, code in enumerate(sorted(stations))}
    ev_lines = []
    for n, e in enumerate(events, start=1):
        t = e.time.astimezone(timezone.utc)
        sec = t.second + t.microsecond / 1e6
        ev_lines.append(
            f"{t.year} {t.month} {t.day} {t.hour} {t.minute} {sec:.3f} {e.latitude:.6f} {e.longitude:.6f} "
            f"{e.depth_km + datum:.4f} 0.00 0.000 0.000 0.000 {n}"
        )
    st_lines = [f"{aliases[c]} {s.latitude:.6f} {s.longitude:.6f}" for c, s in sorted(stations.items())]
    x_lines = []
    for (i, j), dts in sorted(pairs.items()):
        obs = [d for d in dts.values() if d.station in aliases]
        if not obs:
            continue
        x_lines.append(f"# {i + 1:8d} {j + 1:8d} 0.000")
        x_lines += [f"{aliases[d.station]:>10s} {d.dt_s:9.5f} {d.cc:6.4f} {d.phase}" for d in obs]
    bottom = v.settings.max_depth_km + datum + 10  # relocated clusters may move below the search floor
    ddep = max(0.1, round(bottom / 190, 2))
    ddel = max(0.1, round(reach_km / 480, 2))
    control = "\n".join(
        [
            "* event list format, file",
            "1",
            "evlist.txt",
            "* station list format, file",
            "1",
            "stlist.txt",
            "* xcor format, tdif format (12 = tt1 - tt2), file",
            "1 12",
            "xcordata.txt",
            "* model, fine model, P table, S table",
            "vzmodel.txt",
            "vzfine.txt",
            "tt.pg",
            "tt.sg",
            "* vpvs_factor rayparam_min",
            f"{v.model.layers[0].vp_vs:.3f} 0.0",
            "* tt_dep0 tt_dep1 tt_ddep",
            f"0. {bottom:.2f} {ddep:.2f}",
            "* tt_del0 tt_del1 tt_ddel",
            f"0. {reach_km:.2f} {ddel:.2f}",
            "* rmin delmax rmsmax",
            f"{r.min_cc:.3f} {reach_km:.2f} {r.max_rms_s:.3f}",
            "* rpsavgmin rmincut ngoodmin iponly",
            "0 0 0 0",
            "* nboot nbranch_min",
            f"{r.bootstrap} 2",
            "* outputs: catalogue, clusters, log, bootstrap",
            "out.cat",
            "out.clust",
            "out.log",
            "out.boot",
            "",
        ]
    )
    return Inputs(
        events="\n".join(ev_lines) + "\n",
        stations="\n".join(st_lines) + "\n",
        xcor="\n".join(x_lines) + "\n",
        model=model_file(v.model, datum, bottom),
        control=control,
        ids={n: n - 1 for n in range(1, len(events) + 1)},
        aliases=aliases,
    )


@dataclass
class Relocated:
    """One line of GrowClust's relocated catalogue."""

    number: int
    time: datetime
    latitude: float
    longitude: float
    depth_km: float  # below sea level (the datum taken off again)
    cluster: int
    cluster_size: int
    pairs: int
    diff_p: int
    diff_s: int
    rms_p: float
    rms_s: float
    mad_h_km: float
    mad_z_km: float
    mad_t_s: float


def parse_catalogue(text: str, datum: float) -> list[Relocated]:
    """GrowClust's out.cat."""
    out = []
    for line in text.splitlines():
        t = line.split()
        if len(t) < 22:
            continue
        y, mo, d, h, mi = (int(x) for x in t[:5])
        when = datetime(y, mo, d, h, mi, tzinfo=timezone.utc) + timedelta(seconds=float(t[5]))
        out.append(
            Relocated(
                number=int(t[6]),
                time=when,
                latitude=float(t[7]),
                longitude=float(t[8]),
                depth_km=float(t[9]) - datum,
                cluster=int(t[12]),
                cluster_size=int(t[13]),
                pairs=int(t[14]),
                diff_p=int(t[15]),
                diff_s=int(t[16]),
                rms_p=float(t[17]),
                rms_s=float(t[18]),
                mad_h_km=float(t[19]),
                mad_z_km=float(t[20]),
                mad_t_s=float(t[21]),
            )
        )
    return out


def parse_bootstrap(text: str, datum: float) -> dict[int, np.ndarray]:
    """GrowClust's out.boot: per event number, its resampled (lat, lon, depth) where it stayed in a cluster."""
    lines = text.splitlines()
    if not lines:
        return {}
    nq, nboot = (int(x) for x in lines[0].split()[:2])
    out = {}
    i = 1
    for _ in range(nq):
        if i >= len(lines):
            break
        number = int(lines[i].split()[1])
        rows = [ln.split() for ln in lines[i + 1 : i + 1 + nboot]]
        kept = [(float(r[0]), float(r[1]), float(r[2]) - datum) for r in rows if len(r) >= 5 and int(r[4]) >= 2]
        out[number] = np.array(kept).reshape(-1, 3)
        i += 1 + nboot
    return out


def covariance(samples: np.ndarray) -> np.ndarray | None:
    """The east, north, depth covariance (km^2) of bootstrap positions, or None with fewer than five."""
    if len(samples) < 5:
        return None
    lat0 = float(samples[:, 0].mean())
    frame = Frame(lat0, float(samples[:, 1].mean()))
    xyz = np.array([[*frame.to_local(la, lo, 0)[:2], z] for la, lo, z in samples])
    return np.cov(xyz.T)


def growclust(
    inputs: Inputs, timeout_s: float = 1800, tool: str | None = None, keep: Path | None = None
) -> tuple[str, str]:
    """Run GrowClust; returns its catalogue and bootstrap output."""
    exe = tool or find_tools(("growclust",))["growclust"]
    with tempfile.TemporaryDirectory(prefix="growclust-") as d:
        wd = Path(d)
        for name, text in (
            ("evlist.txt", inputs.events),
            ("stlist.txt", inputs.stations),
            ("xcordata.txt", inputs.xcor),
            ("vzmodel.txt", inputs.model),
            ("growclust.inp", inputs.control),
        ):
            (wd / name).write_text(text)
        out = run([exe, "growclust.inp"], wd, timeout_s)
        if keep is not None:
            shutil.copytree(wd, keep, dirs_exist_ok=True)
        if not (wd / "out.cat").exists():
            raise ToolError(f"GrowClust wrote no catalogue: {out[-500:]}")
        boot = (wd / "out.boot").read_text() if (wd / "out.boot").exists() else ""
        return (wd / "out.cat").read_text(), boot


def origin_for(r: Relocated, e: Located, cov: np.ndarray | None, v: Volcano, at: datetime) -> dict[str, Any]:
    """The relocated origin for PUT /v1/events/{id}/origin, with GrowClust's relative uncertainty."""
    assert v.model is not None
    a = e.origin
    unc: dict[str, Any] = {"semi_major_km": None, "semi_minor_km": None, "azimuth_deg": None}
    dz = dt = None
    if cov is not None:
        major, minor, az = ellipse(cov)
        unc = {"semi_major_km": round(major, 3), "semi_minor_km": round(minor, 3), "azimuth_deg": round(az, 1)}
        dz = round(math.sqrt(max(float(cov[2, 2]), 0)), 3)
    elif r.mad_h_km >= 0:
        s = round(MAD_TO_SIGMA * r.mad_h_km / math.sqrt(2), 3)
        unc = {"semi_major_km": s, "semi_minor_km": s, "azimuth_deg": None}
        dz = round(MAD_TO_SIGMA * r.mad_z_km, 3)
    if r.mad_t_s >= 0:
        dt = round(MAD_TO_SIGMA * r.mad_t_s, 4)
    n = r.diff_p + r.diff_s
    rms = math.sqrt((r.rms_p**2 * r.diff_p + r.rms_s**2 * r.diff_s) / n) if n else None
    model = f"{v.model.describe()}; relocated {at:%Y-%m-%dT%H:%MZ}, cluster of {r.cluster_size}, {n} differential times"
    return {
        "origin": {
            "method": f"growclust-{v.model.tag}",
            "time": r.time.isoformat().replace("+00:00", "Z"),
            "latitude": round(r.latitude, 6),
            "longitude": round(r.longitude, 6),
            "depth_km": round(r.depth_km, 3),
            "depth_type": "from location",
            **unc,
            "depth_uncertainty_km": dz,
            "time_uncertainty_s": dt,
            "rms_s": round(rms, 4) if rms is not None else None,
            "azimuthal_gap_deg": a.get("azimuthal_gap_deg"),
            "used_phase_count": a.get("used_phase_count", 0),
            "used_station_count": a.get("used_station_count", 0),
            "min_distance_km": a.get("min_distance_km"),
            "earth_model": model[:128],
            "evaluation_mode": "automatic",
            "evaluation_status": "preliminary",
        },
        "arrivals": [],
    }


@dataclass
class Result:
    """What a relocation run produced."""

    events: int = 0
    pairs: int = 0
    catalogue_dt: int = 0
    cc_dt: int = 0
    relocated: list[tuple[Located, dict[str, Any]]] = field(default_factory=list)
    clusters: int = 0
    details: dict[str, Relocated] = field(default_factory=dict)  # GrowClust's line per relocated event id


def relocate(
    v: Volcano,
    events: list[Located],
    stations: dict[str, Station],
    fetch: WaveformFetch | None = None,
    tool: str | None = None,
    keep: Path | None = None,
    progress: Progress | None = None,
) -> Result:
    """Relocate events (with absolute origins in the volcano's model): pairs within max_pair_km, their catalogue
    differential times, replaced by cross-correlated ones where the waveforms correlate, then GrowClust. Returns the
    relocated origins of the events that joined a cluster; the absolute origins are left as they are."""
    assert v.model is not None
    r = v.relocation
    net = network(v, stations)
    res = Result(events=len(events))
    frame = Frame(v.settings.summit_lat, v.settings.summit_lon)
    pairs = select_pairs(positions(events, frame), r.max_pair_km, r.max_neighbours)
    waves: dict[int, dict[Any, Any]] = {}
    obs: dict[tuple[int, int], dict[tuple[str, str], DiffTime]] = {}
    for n, (i, j) in enumerate(pairs):
        if progress is not None and n % 25 == 0:
            progress("correlating", n, len(pairs))
        dts = catalogue_dt(events[i], events[j], r.catalogue_cc)
        if fetch is not None:
            for k in (i, j):
                if k not in waves:
                    try:
                        waves[k] = fetch(events[k])
                    except Exception as e:  # a missing waveform only loses the correlation
                        LOG.warning("no waveforms for %s: %s", events[k].id, e)
                        waves[k] = {}
            dts.update(correlate_pair(events[i], events[j], waves[i], waves[j], r))
        dts = {k: d for k, d in dts.items() if k[0] in net}
        if len({k[0] for k in dts}) >= r.min_stations:
            obs[(i, j)] = dts
    res.pairs = len(obs)
    res.cc_dt = sum(d.correlated for dts in obs.values() for d in dts.values())
    res.catalogue_dt = sum(len(d) for d in obs.values()) - res.cc_dt
    if not obs:
        return res
    datum = datum_km(v, net.values())
    reach = max(math.hypot(*frame.to_local(s.latitude, s.longitude, 0)[:2]) for s in net.values())
    reach += v.settings.radius_km * math.sqrt(2) + 2
    if progress is not None:
        progress("relocating", len(pairs), len(pairs))
    inputs = write_inputs(v, events, net, obs, datum, reach)
    cat, boot = growclust(inputs, tool=tool, keep=keep)
    samples = parse_bootstrap(boot, datum)
    at = datetime.now(timezone.utc)
    clusters = set()
    for rel in parse_catalogue(cat, datum):
        if rel.cluster_size < 2 or rel.diff_p + rel.diff_s == 0:
            continue
        ev = events[inputs.ids[rel.number]]
        clusters.add(rel.cluster)
        res.details[ev.id] = rel
        res.relocated.append((ev, origin_for(rel, ev, covariance(samples.get(rel.number, np.empty((0, 3)))), v, at)))
    res.clusters = len(clusters)
    return res
