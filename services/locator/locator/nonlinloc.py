"""NonLinLoc (Lomax): travel-time grids per model and station set, NLLoc per event, and its .hyp output."""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np

from .config import Corrections, Volcano, data_dir
from .geometry import Frame, Station, azimuth_deg, azimuthal_gap
from .grid import ellipse
from .locate import SIGMA, Pick, enough, usable

LOG = logging.getLogger("locator")
PROGRAMS = ("Vel2Grid", "Grid2Time", "NLLoc")
GRID_FORMAT = 1  # bump when the grid files written for a key change


class ToolError(RuntimeError):
    """A location program failed, timed out or is missing: the event is not located (and not by another method)."""


def find_tools(names: tuple[str, ...] = PROGRAMS) -> dict[str, str]:
    """Paths of the programs: in $LOCATOR_TOOLS, else on PATH."""
    out = {}
    base = os.environ.get("LOCATOR_TOOLS", "")
    for n in names:
        p = os.path.join(base, n) if base else shutil.which(n)
        if not p or not os.access(p, os.X_OK):
            raise ToolError(f"{n} not found (set LOCATOR_TOOLS to the directory with the location tools)")
        out[n] = p
    return out


def run(cmd: list[str], cwd: Path, timeout: float) -> str:
    """Run a program; ToolError when it fails or takes too long."""
    try:
        p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired as e:
        raise ToolError(f"{Path(cmd[0]).name} timed out after {timeout:g} s") from e
    except OSError as e:
        raise ToolError(f"{Path(cmd[0]).name}: {e}") from e
    if p.returncode != 0:
        raise ToolError(f"{Path(cmd[0]).name} exited {p.returncode}: {(p.stderr or p.stdout)[-500:]}")
    return p.stdout


@dataclass(frozen=True)
class Grid:
    """The 2-D travel-time grid (distance by depth) every station's times are computed on, in km (z down)."""

    step: float
    n_dist: int
    z0: float
    n_z: int


def network(v: Volcano, stations: dict[str, Station]) -> dict[str, Station]:
    """The stations within reach of the volcano's search volume."""
    frame = Frame(v.settings.summit_lat, v.settings.summit_lon)
    reach = v.search.station_radius_km or 2 * v.settings.radius_km
    out = {}
    for code, s in sorted(stations.items()):
        x, y, _ = frame.to_local(s.latitude, s.longitude, s.elevation_m)
        if math.hypot(x, y) <= reach:
            out[code] = s
    return out


def labels(stations: dict[str, Station]) -> dict[str, str]:
    """NonLinLoc's name for each station (NET_STA): the station code when it is unique and short enough for NLLoc's
    six-character output, else a stable hash of NET_STA."""
    sta = [c.split("_", 1)[-1] for c in stations]
    out = {}
    for code, s in zip(stations, sta, strict=True):
        short = len(s) <= 6 and sta.count(s) == 1 and not re.match(r"^Z[0-9a-f]{5}$", s)
        out[code] = s if short else "Z" + hashlib.sha1(code.encode()).hexdigest()[:5]
    return out


def grid_for(v: Volcano, stations: dict[str, Station]) -> Grid:
    """A grid reaching from every station to every point of the search volume, from above the highest station or
    summit down below the search floor."""
    frame = Frame(v.settings.summit_lat, v.settings.summit_lon)
    st = v.search.grid_km
    far = max(math.hypot(*frame.to_local(s.latitude, s.longitude, 0)[:2]) for s in stations.values())
    reach = far + v.settings.radius_km * math.sqrt(2) + 1.0
    high = max([v.settings.summit_elevation_m, *(s.elevation_m for s in stations.values())]) / 1000
    z0 = math.floor((-high - 2 * st) / st) * st
    bottom = v.settings.max_depth_km + 1.0
    return Grid(st, math.ceil(reach / st) + 1, round(z0, 6), math.ceil((bottom - z0) / st) + 1)


def grid_key(v: Volcano, stations: dict[str, Station], grid: Grid) -> str:
    """What the travel times depend on, hashed: the model, the grid, the projection and the stations."""
    assert v.model is not None
    doc = {
        "format": GRID_FORMAT,
        "model": v.model.digest(),
        "grid": [grid.step, grid.n_dist, grid.z0, grid.n_z],
        "origin": [v.settings.summit_lat, v.settings.summit_lon],
        "stations": [
            [c, n, s.latitude, s.longitude, s.elevation_m]
            for (c, s), n in zip(sorted(stations.items()), [labels(stations)[c] for c in sorted(stations)], strict=True)
        ],
    }
    return hashlib.sha256(json.dumps(doc).encode()).hexdigest()[:16]


def trans(v: Volcano) -> str:
    """The projection: azimuthal equidistant around the summit."""
    return f"TRANS AZIMUTHAL_EQUIDIST WGS-84 {v.settings.summit_lat:.6f} {v.settings.summit_lon:.6f} 0.0"


def vel2grid_control(v: Volcano, grid: Grid, root: str) -> str:
    """Vel2Grid's control file: the layered model on the 2-D grid, P and S."""
    assert v.model is not None
    lines = [
        "CONTROL 1 54321",
        trans(v),
        f"VGOUT {root}/model/layer",
        "VGTYPE P",
        "VGTYPE S",
        f"VGGRID 2 {grid.n_dist} {grid.n_z} 0.0 0.0 {grid.z0:.4f} {grid.step:g} {grid.step:g} {grid.step:g} SLOW_LEN",
    ]
    for i, la in enumerate(v.model.layers):
        top = min(la.top_km, grid.z0) if i == 0 else la.top_km  # the first layer fills the grid above it
        lines.append(f"LAYER {top:.4f} {la.vp_km_s:.4f} 0.0 {la.vs_km_s:.4f} 0.0 2.7 0.0")
    return "\n".join(lines) + "\n"


def grid2time_control(v: Volcano, stations: dict[str, Station], root: str, phase: str) -> str:
    """Grid2Time's control file for one phase: every station at its position and elevation."""
    lines = [
        "CONTROL 1 54321",
        trans(v),
        f"GTFILES {root}/model/layer {root}/time/layer {phase}",
        "GTMODE GRID2D ANGLES_NO",
        "GT_PLFD 1.0e-3 0",
    ]
    names = labels(stations)
    lines += [
        f"GTSRCE {names[code]} LATLON {s.latitude:.6f} {s.longitude:.6f} 0.0 {s.elevation_m / 1000:.4f}"
        for code, s in sorted(stations.items())
    ]
    return "\n".join(lines) + "\n"


def travel_times(v: Volcano, stations: dict[str, Station], cache: Path, tools: dict[str, str]) -> tuple[Path, Grid]:
    """The travel-time grids for the volcano's model and stations, computed once per key into cache/<volcano>-<key>.
    Returns the grids' root (time/layer) and the grid."""
    grid = grid_for(v, stations)
    key = grid_key(v, stations, grid)
    d = cache / f"{v.id}-{key}"
    if (d / "done").exists():
        return d / "time" / "layer", grid
    tmp = Path(tempfile.mkdtemp(prefix=f"{v.id}-", dir=cache))
    try:
        (tmp / "model").mkdir()
        (tmp / "time").mkdir()
        (tmp / "vel2grid.in").write_text(vel2grid_control(v, grid, str(tmp)))
        run([tools["Vel2Grid"], "vel2grid.in"], tmp, 600)
        for ph in ("P", "S"):
            (tmp / f"grid2time-{ph}.in").write_text(grid2time_control(v, stations, str(tmp), ph))
            run([tools["Grid2Time"], f"grid2time-{ph}.in"], tmp, 1800)
        names = labels(stations)
        missing = [
            c for c in stations for ph in "PS" if not (tmp / "time" / f"layer.{ph}.{names[c]}.time.hdr").exists()
        ]
        if missing:
            raise ToolError(f"Grid2Time wrote no grid for {', '.join(missing[:5])}")
        (tmp / "done").write_text(key)
        if not (d / "done").exists():  # another process may have finished the same grids first
            shutil.rmtree(d, ignore_errors=True)
            tmp.rename(d)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    for old in cache.glob(f"{v.id}-*"):
        if old != d and (old / "done").exists():
            shutil.rmtree(old, ignore_errors=True)
    LOG.info("travel times for %s (%s): %d stations, grid %s", v.id, key, len(stations), grid)
    return d / "time" / "layer", grid


def obs_line(p: Pick, label: str, weight: float = 1.0) -> str:
    """One pick in NLLOC_OBS format, with its Gaussian uncertainty and prior weight."""
    t = p.time.astimezone(timezone.utc)
    sec = t.second + t.microsecond / 1e6
    err = p.sigma or SIGMA[p.phase]
    return (
        f"{label:<6s} ?    ?    ? {p.phase:<6s} ? {t:%Y%m%d} {t:%H%M} {sec:8.4f} GAU {err:9.2e}"
        f" -1.00e+00 -1.00e+00 -1.00e+00 {weight:g}"
    )


def nlloc_control(
    v: Volcano,
    times: Path,
    obs: str,
    out: str,
    delays: str = "",
    statistics: Corrections | None = None,
    depth_km: float | None = None,
) -> str:
    """NLLoc's control file: the oct-tree search with the EDT likelihood over the search volume around the summit,
    or with depth_km over a 100 m slab at that depth."""
    s, q = v.settings, v.search
    top = -s.summit_elevation_m / 1000
    nx = max(2, math.ceil(2 * s.radius_km / 0.1) + 1)
    nz = max(2, math.ceil((s.max_depth_km - top) / 0.1) + 1)
    cells = max(2, round(2 * s.radius_km))
    cells_z = max(2, round(s.max_depth_km - top))
    if depth_km is not None:
        top, nz, cells_z = depth_km - 0.05, 2, 1
    lines = [
        "CONTROL 1 54321",
        trans(v),
        "LOCSIG kaldera locator",
        f"LOCFILES {obs} NLLOC_OBS {times} {out}",
        "LOCHYPOUT SAVE_NLLOC_ALL",
        f"LOCSEARCH OCT {cells} {cells} {cells_z} 0.005 30000 2000 0 1",
        f"LOCGRID {nx} {nx} {nz} {-s.radius_km:.4f} {-s.radius_km:.4f} {top:.4f} 0.1 0.1 0.1 PROB_DENSITY SAVE",
        "LOCMETH EDT_OT_WT 9999.0 4 -1 -1 -1 0 -1.0 1",
        "LOCGAU 0.0 0.0",
        f"LOCGAU2 {q.model_error_fraction:g} {q.model_error_min_s:g} {q.model_error_max_s:g}",
        "LOCPHASEID P P p Pg",
        "LOCPHASEID S S s Sg",
        "LOCQUAL2ERR 0.05 0.1 0.2 0.5 99999.9",
        "LOCANGLES ANGLES_NO 5",
    ]
    if statistics is not None:
        c = statistics
        lines.append(
            f"LOCPHSTAT {c.max_rms_s:g} {c.min_phases} {c.max_gap_deg:g} 1.0 1.0 {c.max_ellipsoid_km:g} -9.0 999.0"
        )
    if delays:
        lines.append(delays.rstrip())
    return "\n".join(lines) + "\n"


@dataclass
class Phase:
    """One pick's use in a NonLinLoc location."""

    station: str
    phase: str
    residual_s: float
    weight: float
    distance_km: float


@dataclass
class Hyp:
    """What NLLoc wrote for one event."""

    status: str
    message: str
    time: datetime | None = None
    latitude: float = 0.0
    longitude: float = 0.0
    depth_km: float = 0.0
    rms_s: float = 0.0
    phases_used: int = 0
    gap_deg: float = 360.0
    min_distance_km: float = 0.0
    cov: np.ndarray = field(default_factory=lambda: np.zeros((3, 3)))
    phases: list[Phase] = field(default_factory=list)


def _fields(line: str) -> dict[str, str]:
    toks = line.split()
    return {toks[i]: toks[i + 1] for i in range(1, len(toks) - 1)}


def parse_hyp(text: str) -> Hyp:
    """Parse one event of a .hyp file (NLLOC ... END_NLLOC)."""
    m = re.search(r'^NLLOC\s+"[^"]*"\s+"([^"]*)"\s+"([^"]*)"', text, re.M)
    if not m:
        raise ValueError("not a NonLinLoc hypocentre")
    h = Hyp(status=m.group(1), message=m.group(2))
    in_phases = False
    for line in text.splitlines():
        key = line.split(" ", 1)[0]
        if key == "GEOGRAPHIC":
            t = line.split()
            y, mo, d, hh, mi = (int(x) for x in t[2:7])
            sec = float(t[7])
            h.time = datetime(y, mo, d, hh, mi, tzinfo=timezone.utc) + timedelta(seconds=sec)
            f = _fields(line)
            h.latitude, h.longitude, h.depth_km = float(f["Lat"]), float(f["Long"]), float(f["Depth"])
        elif key == "QUALITY":
            f = _fields(line)
            h.rms_s, h.phases_used = float(f["RMS"]), int(f["Nphs"])
            h.gap_deg, h.min_distance_km = float(f["Gap"]), float(f["Dist"])
        elif key == "STATISTICS":
            f = _fields(line)
            xx, xy, xz = float(f["CovXX"]), float(f["XY"]), float(f["XZ"])
            yy, yz, zz = float(f["YY"]), float(f["YZ"]), float(f["ZZ"])
            h.cov = np.array([[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]])
        elif key == "PHASE":
            in_phases = True
        elif key == "END_PHASE":
            in_phases = False
        elif in_phases and ">" in line:
            left, right = line.split(">", 1)
            lt, rt = left.split(), right.split()
            h.phases.append(Phase(lt[0], lt[4], float(rt[1]), float(rt[2]), float(rt[6])))
    return h


def origin_from(h: Hyp, use: list[Pick], stations: dict[str, Station], v: Volcano) -> dict[str, Any]:
    """The origin and arrivals for PUT /v1/events/{id}/origin (without based_on_version)."""
    assert v.model is not None and h.time is not None
    frame = Frame(h.latitude, h.longitude)
    by_phase = {(ph.station, ph.phase): ph for ph in h.phases}
    arrivals: list[dict[str, Any]] = []
    azimuths: dict[str, float] = {}
    distances: dict[str, float] = {}
    sigmas: list[float] = []
    for p in use:
        st = stations[p.station]
        x, y, _ = frame.to_local(st.latitude, st.longitude, st.elevation_m)
        dist, az = math.hypot(x, y), azimuth_deg(x, y)
        ph = by_phase.get((p.station, p.phase))
        used = ph is not None and ph.weight > 0
        if used:
            azimuths[p.station], distances[p.station] = az, dist
            sigmas.append(p.sigma or SIGMA[p.phase])
        arrivals.append(
            {
                "sid": p.sid,
                "phase": p.phase,
                "residual_s": round(ph.residual_s, 4) if used and ph else 0.0,
                "distance_km": round(dist, 3),
                "azimuth_deg": round(az, 1),
                "weight": round(ph.weight, 4) if used and ph else 0.0,
            }
        )
    # The covariance of the location's probability density: its horizontal marginal gives the ellipse (1 sigma, as
    # the grid method reports; NonLinLoc's own 68% 2-D ellipse is 1.52 times larger) and ZZ the depth uncertainty.
    major, minor, az = ellipse(h.cov)
    tag = v.model.tag
    earth = v.model.describe() + (", station corrections" if v.corrections.enabled else "")
    return {
        "origin": {
            "method": f"nonlinloc-{tag}",
            "time": h.time.isoformat().replace("+00:00", "Z"),
            "latitude": round(h.latitude, 6),
            "longitude": round(h.longitude, 6),
            "depth_km": round(h.depth_km, 3),
            "depth_type": "from location",
            "semi_major_km": round(major, 3),
            "semi_minor_km": round(minor, 3),
            "azimuth_deg": round(az, 1),
            "depth_uncertainty_km": round(math.sqrt(max(float(h.cov[2, 2]), 0.0)), 3),
            "time_uncertainty_s": round(float(np.sqrt(1 / np.sum(1 / np.array(sigmas) ** 2))), 4) if sigmas else None,
            "rms_s": round(h.rms_s, 4),
            "azimuthal_gap_deg": round(azimuthal_gap(list(azimuths.values())), 1),
            "used_phase_count": sum(1 for a in arrivals if a["weight"] > 0),
            "used_station_count": len(azimuths),
            "min_distance_km": round(min(distances.values()), 3) if distances else None,
            "earth_model": earth[:128],
            "evaluation_mode": "automatic",
            "evaluation_status": "preliminary",
        },
        "arrivals": arrivals,
    }


def on_edge(h: Hyp, v: Volcano) -> bool:
    """Whether the solution lies on the search volume's floor or rim."""
    frame = Frame(v.settings.summit_lat, v.settings.summit_lon)
    x, y, _ = frame.to_local(h.latitude, h.longitude, 0)
    return h.depth_km >= v.settings.max_depth_km - 0.1 or math.hypot(x, y) >= v.settings.radius_km - 0.1


def poor(h: Hyp, v: Volcano) -> bool:
    """Whether the picks do not fit a source in the volume: on its floor or rim, or a residual RMS over max_rms_s."""
    return on_edge(h, v) or h.rms_s > v.search.max_rms_s


class Locator:
    """Locates events with NonLinLoc: grids cached under cache_dir, one temporary directory per run."""

    def __init__(self, cache_dir: Path, tools: dict[str, str] | None = None) -> None:
        self.cache = cache_dir.resolve()
        self.cache.mkdir(parents=True, exist_ok=True)
        self.tools = tools or find_tools()

    def delays(self, v: Volcano) -> dict[tuple[str, str], tuple[int, float]]:
        """The station corrections to apply, when enabled and present."""
        if not v.corrections.enabled:
            return {}
        p = corrections_path(v)
        if not p.exists():
            LOG.warning("station corrections for %s are enabled but %s does not exist", v.id, p)
            return {}
        return parse_delays(p.read_text())

    def run_nlloc(
        self,
        v: Volcano,
        events: list[list[Pick]],
        stations: dict[str, Station],
        delays: dict[tuple[str, str], tuple[int, float]] | None = None,
        statistics: Corrections | None = None,
        keep: dict[str, Path] | None = None,
        weights: dict[tuple[str, str], float] | None = None,
        depth_km: float | None = None,
    ) -> list[Hyp]:
        """Run NLLoc over events (each a list of usable picks) and return the hypocentres in order: with the given
        station delays (else the volcano's), the phase statistics' quality thresholds, output files to keep, prior
        weights by (station, phase) and a fixed depth."""
        net = network(v, stations)
        times, _ = travel_times(v, net, self.cache, self.tools)
        with tempfile.TemporaryDirectory(prefix="nlloc-") as d:
            wd = Path(d)
            (wd / "out").mkdir()
            names = labels(net)
            w = weights or {}
            obs = "\n\n".join(
                "\n".join(obs_line(p, names[p.station], w.get((p.station, p.phase), 1.0)) for p in ev) for ev in events
            )
            (wd / "obs").write_text(obs + "\n")
            applied = self.delays(v) if delays is None else delays
            control = nlloc_control(v, times, "obs", "out/loc", format_delays(applied, names), statistics, depth_km)
            (wd / "nlloc.in").write_text(control)
            run([self.tools["NLLoc"], "nlloc.in"], wd, v.search.timeout_s * max(1, len(events)))
            # One event: its own file, with the phases. Several: the summary, in order and without phases (the
            # per-event files are named by origin second and can collide).
            summary = wd / "out" / "loc.sum.grid0.loc.hyp"
            if len(events) > 1 and summary.exists():
                texts = [t + "END_NLLOC" for t in summary.read_text().split("END_NLLOC") if "NLLOC" in t]
            else:
                texts = [
                    p.read_text() for p in sorted((wd / "out").glob("loc.*.grid0.loc.hyp")) if ".sum." not in p.name
                ]
            if keep:
                for name, dest in keep.items():
                    src = wd / "out" / name
                    if src.exists():
                        shutil.copy(src, dest)
            codes = {label: code for code, label in names.items()}
            out = [parse_hyp(t) for t in texts]
        for h in out:
            for ph in h.phases:
                ph.station = codes.get(ph.station, ph.station)
        return out

    def locate(self, picks: list[Pick], stations: dict[str, Station], v: Volcano) -> dict[str, Any] | None:
        """The origin, or None when the picks cannot constrain a location. ToolError when NonLinLoc fails."""
        net = network(v, stations)
        use = usable(picks, net)
        if not enough(use):
            return None
        hyps = self.run_nlloc(v, [use], stations)
        if not hyps:
            raise ToolError("NLLoc wrote no hypocentre")
        h = hyps[0]
        if h.status != "LOCATED" or h.time is None:
            LOG.info("NonLinLoc did not locate: %s %s", h.status, h.message)
            return None
        if poor(h, v):
            LOG.info("NonLinLoc solution rejected: rms %.3f s, depth %.2f km", h.rms_s, h.depth_km)
            return None
        return origin_from(h, use, net, v)


def corrections_path(v: Volcano) -> Path:
    """Where the volcano's station corrections are kept: corrections.path, else under $LOCATOR_DATA."""
    assert v.model is not None
    if v.corrections.path:
        return Path(v.corrections.path)
    return data_dir() / "corrections" / f"{v.id}-{v.model.tag}.txt"


def parse_delays(text: str, codes: dict[str, str] | None = None) -> dict[tuple[str, str], tuple[int, float]]:
    """LOCDELAY lines: (station, phase) to (number of residuals, delay in s); codes maps NonLinLoc's names back."""
    out = {}
    for line in text.splitlines():
        t = line.split()
        if len(t) >= 5 and t[0] == "LOCDELAY":
            station = (codes or {}).get(t[1], t[1])
            out[(station, t[2])] = (int(t[3]), float(t[4]))
    return out


def format_delays(delays: dict[tuple[str, str], tuple[int, float]], names: dict[str, str] | None = None) -> str:
    """LOCDELAY lines, with stations by NonLinLoc's names when given (stations without one are left out)."""
    lines = []
    for (station, phase), (n, dt) in sorted(delays.items()):
        label = station if names is None else names.get(station)
        if label:
            lines.append(f"LOCDELAY {label} {phase} {n} {dt:.4f}")
    return "".join(line + "\n" for line in lines)


def estimate_corrections(
    loc: Locator, v: Volcano, events: list[list[Pick]], stations: dict[str, Station], min_residuals: int = 3
) -> tuple[str, int]:
    """Station delays from well-located events by NonLinLoc's iteration: each run's average residuals (of the events
    passing the quality thresholds) are added to the delays the next run applies. Returns the LOCDELAY lines and how
    many events passed in the last run."""
    net = network(v, stations)
    codes = {label: code for code, label in labels(net).items()}
    use = [u for u in (usable(ev, net) for ev in events) if enough(u)]
    delays: dict[tuple[str, str], tuple[int, float]] = {}
    passed = 0
    for _ in range(max(1, v.corrections.iterations)):
        with tempfile.TemporaryDirectory(prefix="nlldelay-") as d:
            out = Path(d) / "totcorr"
            hyps = loc.run_nlloc(
                v,
                use,
                stations,
                delays=delays,
                statistics=v.corrections,
                keep={"loc.sum.grid0.loc.stat_totcorr": out},
            )
            passed = sum(
                1
                for h in hyps
                if h.status == "LOCATED"
                and h.rms_s <= v.corrections.max_rms_s
                and h.phases_used >= v.corrections.min_phases
                and h.gap_deg <= v.corrections.max_gap_deg
            )
            if not out.exists():
                raise ToolError("NLLoc wrote no station statistics")
            delays = {k: nd for k, nd in parse_delays(out.read_text(), codes).items() if nd[0] >= min_residuals}
    return format_delays(delays), passed


__all__ = [
    "Hyp",
    "Locator",
    "ToolError",
    "corrections_path",
    "estimate_corrections",
    "find_tools",
    "parse_hyp",
]
