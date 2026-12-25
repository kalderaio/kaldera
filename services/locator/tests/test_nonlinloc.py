"""NonLinLoc: settings, control files, the .hyp output, the grid cache, and (when the tools are built) synthetic
events in the layered model located by the real programs."""

from __future__ import annotations

import math
import os
from datetime import timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from layered import travel_time
from test_locator import FRAME, STATIONS, T0

from locator.config import Model, Volcano, from_volcano
from locator.follower import App, has_method, method_of, parse_time
from locator.grid import ellipse
from locator.locate import Pick
from locator.nonlinloc import (
    Locator,
    ToolError,
    estimate_corrections,
    find_tools,
    format_delays,
    grid2time_control,
    grid_for,
    grid_key,
    labels,
    network,
    nlloc_control,
    obs_line,
    parse_delays,
    parse_hyp,
    vel2grid_control,
)

FIXTURES = Path(__file__).parent / "fixtures"
TOOLS = Path(__file__).resolve().parents[3] / "bin" / "location-tools"
LAYERS = [
    {"top_km": -3.0, "vp_km_s": 2.5},
    {"top_km": -1.5, "vp_km_s": 3.2},
    {"top_km": 0.0, "vp_km_s": 4.0},
    {"top_km": 2.0, "vp_km_s": 5.0},
    {"top_km": 4.0, "vp_km_s": 5.6},
    {"top_km": 8.0, "vp_km_s": 6.0},
    {"top_km": 14.0, "vp_km_s": 6.5},
]


def volcano(**location: Any) -> dict[str, Any]:
    loc = {
        "summit": {"lat": -7.5407, "lon": 100.4457, "elevation_m": 2930},
        "radius_km": 10,
        "max_depth_km": 15,
        "model": {"name": "generic-andesitic", "layers": LAYERS},
    }
    loc.update(location)
    return {"id": "v1", "location": loc}


def settings(**location: Any) -> Volcano:
    v = from_volcano(volcano(**location))
    assert v is not None
    return v


V = settings()
assert V.model is not None
MODEL = V.model


def test_settings() -> None:
    assert V.nonlinloc and V.method == "nonlinloc" and MODEL.tag == "generic-andesitic-v1" and not MODEL.calibrated
    assert MODEL.layers[0].vs_km_s == pytest.approx(2.5 / 1.73)
    homog = settings(model=None)
    assert homog is not None and not homog.nonlinloc and method_of(homog) == "grid-l2-homogeneous-v1"
    forced = settings(method="homogeneous")
    assert forced is not None and not forced.nonlinloc
    tuned = settings(relocation={"max_pair_km": 1.5, "p_window_s": [-0.05, 0.3], "unknown": 1})
    assert tuned is not None and tuned.relocation.max_pair_km == 1.5 and tuned.relocation.p_window_s == (-0.05, 0.3)
    for bad in (
        {"model": {"name": "Bad Name", "layers": LAYERS}},
        {"model": {"name": "m", "layers": [LAYERS[1], LAYERS[0]]}},
        {"model": {"name": "m", "layers": []}},
        {"method": "nonlinloc", "model": None},
        {"method": "hypoinverse"},
    ):
        with pytest.raises(ValueError):
            from_volcano(volcano(**bad))
    assert method_of(V) == "nonlinloc-generic-andesitic-v1"
    assert has_method({"origins": [{"method": "nonlinloc-generic-andesitic-v1"}]}, method_of(V))
    assert not has_method({"origin": {"method": "grid-l2-homogeneous-v1"}}, method_of(V))


def test_labels_are_short_unique_and_stable() -> None:
    names = labels(STATIONS)
    assert names["XX_ST01"] == "ST01"
    clash = {"AA_LONGNAME": STATIONS["XX_ST01"], "BB_ST01": STATIONS["XX_ST02"], "CC_ST01": STATIONS["XX_ST03"]}
    got = labels(clash)
    assert len(set(got.values())) == 3 and all(len(n) <= 6 for n in got.values())
    assert got == labels(dict(reversed(list(clash.items()))))


def test_control_files() -> None:
    net = network(V, STATIONS)
    grid = grid_for(V, net)
    assert grid.z0 <= -2.93 - 0.1 and grid.step == 0.1
    assert (grid.n_z - 1) * grid.step + grid.z0 >= 15
    assert (grid.n_dist - 1) * grid.step >= 10 * math.sqrt(2) + 5  # the farthest station to a corner of the volume
    vg = vel2grid_control(V, grid, "/c")
    assert "TRANS AZIMUTHAL_EQUIDIST WGS-84 -7.540700 100.445700 0.0" in vg
    assert f"VGGRID 2 {grid.n_dist} {grid.n_z} 0.0 0.0 {grid.z0:.4f} 0.1 0.1 0.1 SLOW_LEN" in vg
    layers = [ln.split() for ln in vg.splitlines() if ln.startswith("LAYER")]
    assert len(layers) == 7 and float(layers[0][1]) == grid.z0 and float(layers[3][1]) == 2.0
    assert float(layers[3][4]) == pytest.approx(5.0 / 1.73, abs=1e-4)
    gt = grid2time_control(V, net, "/c", "S")
    assert "GTFILES /c/model/layer /c/time/layer S" in gt and "GTMODE GRID2D ANGLES_NO" in gt
    assert "GTSRCE ST01 LATLON -7.546200 100.436800 0.0 2.4100" in gt
    nl = nlloc_control(V, Path("/c/time/layer"), "obs", "out/loc", delays="LOCDELAY ST01 P 5 0.0500\n")
    for want in (
        "LOCFILES obs NLLOC_OBS /c/time/layer out/loc",
        "LOCSEARCH OCT ",
        "LOCGRID 201 201 181 -10.0000 -10.0000 -2.9300 0.1 0.1 0.1 PROB_DENSITY SAVE",
        "LOCMETH EDT_OT_WT ",
        "LOCGAU2 0.02 0.01 0.5",
        "LOCDELAY ST01 P 5 0.0500",
    ):
        assert want in nl
    assert "LOCPHSTAT" not in nl
    line = obs_line(Pick("XX_ST01", "FDSN:XX_ST01_00_H_H_Z", "S", T0 + timedelta(seconds=61.25), 0.08), "ST01")
    assert line.split()[:12] == [
        "ST01",
        "?",
        "?",
        "?",
        "S",
        "?",
        "20261128",
        "0101",
        "1.2500",
        "GAU",
        "8.00e-02",
        "-1.00e+00",
    ]


def test_grid_key_follows_the_model_and_stations() -> None:
    net = network(V, STATIONS)
    grid = grid_for(V, net)
    key = grid_key(V, net, grid)
    assert key == grid_key(V, dict(reversed(list(net.items()))), grid)
    other = from_volcano(
        volcano(model={"name": "generic-andesitic", "layers": [*LAYERS[:-1], {"top_km": 14.0, "vp_km_s": 6.6}]})
    )
    assert other is not None and grid_key(other, net, grid) != key
    renamed = settings(model={"name": "other", "version": 2, "layers": LAYERS})
    assert renamed is not None and grid_key(renamed, net, grid) == key  # the name does not change the times
    moved = dict(net)
    st = moved["XX_ST01"]
    moved["XX_ST01"] = type(st)(st.code, st.latitude, st.longitude, st.elevation_m + 10)
    assert grid_key(V, moved, grid) != key
    assert grid_key(V, {k: s for k, s in net.items() if k != "XX_ST06"}, grid) != key


def test_parse_hyp_and_ellipse() -> None:
    h = parse_hyp((FIXTURES / "event.hyp").read_text())
    assert h.status == "LOCATED" and h.time is not None
    assert h.time.isoformat() == "2026-11-28T00:59:59.999647+00:00"
    assert (h.latitude, h.longitude, h.depth_km) == (-7.545262, 100.452850, 1.468437)
    assert h.rms_s == pytest.approx(0.00238872) and h.phases_used == 12 and h.gap_deg == pytest.approx(106.181)
    assert (
        h.cov[0, 0] == pytest.approx(0.0348375)
        and h.cov[0, 2] == h.cov[2, 0]
        and h.cov[2, 2] == pytest.approx(0.102651)
    )
    assert len(h.phases) == 12 and h.phases[0].station == "ST01" and h.phases[0].phase == "P"
    assert h.phases[0].residual_s == pytest.approx(0.0031) and h.phases[0].weight == pytest.approx(1.1653)
    major, minor, az = ellipse(h.cov)
    # NonLinLoc's own horizontal 68% ellipse (QML_OriginUncertainty) is the same ellipse scaled by sqrt(2.30).
    k = math.sqrt(2.30)
    assert major * k == pytest.approx(0.291124, rel=2e-3) and minor * k == pytest.approx(0.18699, rel=2e-3)
    assert az == pytest.approx(72.251, abs=0.2)
    with pytest.raises(ValueError):
        parse_hyp("nothing")


def test_ellipse_of_a_rotated_covariance() -> None:
    a, b, theta = 0.6, 0.2, math.radians(30)  # semi-axes, major axis 30 degrees east of north
    r = np.array([[math.sin(theta), math.cos(theta)], [math.cos(theta), -math.sin(theta)]])
    h = r @ np.diag([a**2, b**2]) @ r.T
    cov = np.zeros((3, 3))
    cov[:2, :2] = h
    cov[2, 2] = 0.25
    major, minor, az = ellipse(cov)
    assert major == pytest.approx(0.6) and minor == pytest.approx(0.2) and az == pytest.approx(30.0)


def test_delays_round_trip() -> None:
    d = parse_delays(
        "# comment\nLOCDELAY  ST01 P 7        0.031200    0.01\nLOCDELAY  Zab12c S 4 -0.05 0.02\n",
        {"ST01": "XX_ST01", "Zab12c": "YY_LONGNAME"},
    )
    assert d == {("XX_ST01", "P"): (7, 0.0312), ("YY_LONGNAME", "S"): (4, -0.05)}
    assert format_delays(d, {"XX_ST01": "ST01"}) == "LOCDELAY ST01 P 7 0.0312\n"
    assert parse_delays(format_delays(d)) == d


def test_missing_tools(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("LOCATOR_TOOLS", str(tmp_path))
    with pytest.raises(ToolError):
        find_tools()


def test_failures_are_not_located_another_way(monkeypatch: pytest.MonkeyPatch) -> None:
    class Broken:
        def locate(self, *a: Any) -> Any:
            raise ToolError("NLLoc exited 1")

    app = App(client=None)  # type: ignore[arg-type]
    app._nll = Broken()  # type: ignore[assignment]
    app.connected = True
    ev = {"id": "e", "picks": [], "volcano": "v1"}
    for _ in range(3):
        assert app.compute(ev, V) is None
    assert not app.ready()


def synthetic(model: Model, east: float, north: float, depth: float, noise: float = 0.0, seed: int = 0) -> list[Pick]:
    """P and S picks at T0 from a source in the layered model (km east and north of the summit, km below sea level)."""
    rng = np.random.default_rng(seed)
    out = []
    for code, st in STATIONS.items():
        x, y, z = FRAME.to_local(st.latitude, st.longitude, st.elevation_m)
        for ph in "PS":
            t = travel_time(model, ph, math.hypot(x - east, y - north), depth, -z)
            t += rng.normal(0, noise if ph == "P" else 2 * noise) if noise else 0.0
            out.append(Pick(code, f"FDSN:{code}_00_H_H_Z", ph, T0 + timedelta(seconds=t)))
    return out


def test_ray_tracer_agrees_with_a_homogeneous_model() -> None:
    homog = Model("h", (MODEL.layers[0].__class__(-5.0, 3.0, 1.73),))
    assert travel_time(homog, "P", 4.0, 3.0, 0.0) == pytest.approx(5.0 / 3.0)
    assert travel_time(homog, "S", 0.0, 2.0, -1.0) == pytest.approx(3.0 / (3.0 / 1.73))
    # A head wave along a fast interface overtakes the direct ray far enough away.
    two = Model("t", (MODEL.layers[0].__class__(-5.0, 3.0), MODEL.layers[0].__class__(1.0, 6.0)))
    assert travel_time(two, "P", 30.0, 0.0, 0.0) < 30.0 / 3.0


needs_tools = pytest.mark.skipif(
    not all((TOOLS / n).exists() for n in ("NLLoc", "Vel2Grid", "Grid2Time")),
    reason="location tools not built (scripts/tools/build-location-tools.sh)",
)


@pytest.fixture(scope="module")
def nll(tmp_path_factory: pytest.TempPathFactory) -> Locator:
    os.environ["LOCATOR_TOOLS"] = str(TOOLS)
    return Locator(tmp_path_factory.mktemp("grids"))


@needs_tools
@pytest.mark.parametrize(
    ("east", "north", "depth"),
    [(0.0, 0.0, -1.0), (0.8, -0.5, 1.5), (-1.2, 1.0, 3.5), (0.5, 0.5, 6.0), (2.0, -1.5, 9.0)],
)
def test_nonlinloc_recovers_synthetic_sources(nll: Locator, east: float, north: float, depth: float) -> None:
    loc = nll.locate(synthetic(MODEL, east, north, depth), STATIONS, V)
    assert loc is not None
    o = loc["origin"]
    x, y, _ = FRAME.to_local(o["latitude"], o["longitude"], 0)
    h, dz = math.hypot(x - east, y - north), abs(o["depth_km"] - depth)
    print(f"source ({east}, {north}, {depth}): {h * 1000:.0f} m horizontal, {dz * 1000:.0f} m depth")
    assert h < 0.3 and dz < 0.5
    assert o["method"] == "nonlinloc-generic-andesitic-v1" and "uncalibrated" in o["earth_model"]
    assert o["rms_s"] < 0.02 and o["used_phase_count"] == 12 and o["used_station_count"] == 6
    assert 0 < o["semi_minor_km"] <= o["semi_major_km"] < 1 and 0 < o["depth_uncertainty_km"] < 1.5
    assert abs((parse_time(o["time"]) - T0).total_seconds()) < 0.05
    assert len(loc["arrivals"]) == 12 and all(abs(a["residual_s"]) < 0.03 and a["weight"] > 0 for a in loc["arrivals"])


@needs_tools
def test_nonlinloc_with_noise_and_an_outlier(nll: Locator) -> None:
    errors = []
    for seed in range(4):
        picks = synthetic(MODEL, 0.5, 0.3, 2.5, noise=0.02, seed=seed)
        if seed == 0:
            bad = picks[4]
            picks[4] = Pick(bad.station, bad.sid, bad.phase, bad.time + timedelta(seconds=1.5))
        loc = nll.locate(picks, STATIONS, V)
        assert loc is not None
        o = loc["origin"]
        x, y, _ = FRAME.to_local(o["latitude"], o["longitude"], 0)
        errors.append(max(math.hypot(x - 0.5, y - 0.3), abs(o["depth_km"] - 2.5)))
    assert max(errors) < 0.6  # EDT tolerates the outlier


@needs_tools
def test_nonlinloc_grids_are_cached(nll: Locator) -> None:
    nll.locate(synthetic(MODEL, 0, 0, 1), STATIONS, V)
    dirs = sorted(nll.cache.glob("v1-*"))
    assert len(dirs) == 1 and (dirs[0] / "done").exists()
    before = (dirs[0] / "done").stat().st_mtime
    nll.locate(synthetic(MODEL, 0.2, 0, 2), STATIONS, V)
    assert (dirs[0] / "done").stat().st_mtime == before
    fewer = {k: s for k, s in STATIONS.items() if k != "XX_ST06"}
    nll.locate([p for p in synthetic(MODEL, 0, 0, 1) if p.station in fewer], fewer, V)
    now = sorted(nll.cache.glob("v1-*"))
    assert len(now) == 1 and now != dirs  # a new station set, a new key; the old grids are removed


@needs_tools
def test_nonlinloc_outside_the_volume_is_not_reported(nll: Locator) -> None:
    assert nll.locate(synthetic(MODEL, 0, 0, 30), STATIONS, V) is None
    assert nll.locate(synthetic(MODEL, 0, 0, 1)[:3], STATIONS, V) is None  # too few phases


@needs_tools
def test_station_corrections_find_a_late_station(nll: Locator) -> None:
    rng = np.random.default_rng(5)
    events = []
    for _ in range(12):
        picks = synthetic(MODEL, rng.uniform(-2, 2), rng.uniform(-2, 2), rng.uniform(0, 6))  # all at T0
        events.append(
            [
                Pick(p.station, p.sid, p.phase, p.time + timedelta(seconds=0.15))
                if (p.station, p.phase) == ("XX_ST03", "P")
                else p
                for p in picks
            ]
        )
    tuned = settings(corrections={"iterations": 3, "max_rms_s": 0.5, "min_phases": 8})
    assert tuned is not None
    text, passed = estimate_corrections(nll, tuned, events, STATIONS)
    d = parse_delays(text)
    print("corrections:", {k: round(v[1], 3) for k, v in d.items()})
    assert passed == 12
    late = d[("XX_ST03", "P")][1]
    assert late > 0.07 and all(abs(dt) < late for k, (_, dt) in d.items() if k != ("XX_ST03", "P"))


class CatalogueClient:
    """Lists events per catalogue; only "study" turns the application's task on."""

    def __init__(self, task: str) -> None:
        self.task = task
        self.listed: list[str] = []

    def catalogues(self) -> list[dict[str, Any]]:
        return [
            {"id": "main", "settings": {"automatic": []}},
            {"id": "study", "settings": {"automatic": [self.task]}},
            {"id": "other", "settings": {"automatic": []}},
        ]

    def list_events(self, vid: str, start: Any, end: Any, catalogue: str = "main") -> list[dict[str, Any]]:
        self.listed.append(catalogue)
        return []


def test_follows_main_and_catalogues_that_turn_locating_on() -> None:
    client = CatalogueClient("locate")
    app = App(client)  # type: ignore[arg-type]
    app.catalogues.refresh()
    done: list[str] = []
    app.process = lambda ev, again=False: done.append(ev["id"])  # type: ignore[method-assign]
    base = {"volcano": "v1", "evaluation_status": "confirmed", "picks": []}
    for i, cat in enumerate(["main", "study", "other"]):
        app.on_change("create", {**base, "id": f"e{i}", "catalogue": cat})
    assert done == ["e0", "e1"]
    app.volcanoes = {"v1": V}
    app.refresh = lambda: None  # type: ignore[method-assign]
    app.catch_up(T0, T0 + timedelta(minutes=1))
    assert client.listed == ["main", "study"]
