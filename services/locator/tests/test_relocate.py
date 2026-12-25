"""Relocation: pairs, differential times, correlation, GrowClust's files, and (when built) a perturbed synthetic
cluster tightened by the real program."""

from __future__ import annotations

import dataclasses
import itertools
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest
from layered import travel_time
from test_locator import FRAME, STATIONS, T0
from test_nonlinloc import FIXTURES, MODEL, TOOLS, V

from locator.locate import Pick
from locator.relocate import (
    DiffTime,
    Located,
    catalogue_dt,
    correlate_pair,
    covariance,
    datum_km,
    lag,
    model_file,
    origin_for,
    parse_bootstrap,
    parse_catalogue,
    relocate,
    select_pairs,
    write_inputs,
)

CATALOGUE = (FIXTURES / "growclust.cat").read_text()
BOOT = (FIXTURES / "growclust.boot").read_text()


def event(k: int, east: float, north: float, depth: float, shift_s: float = 0.0) -> Located:
    """A located event with exact picks from (east, north, depth), its origin time shifted by shift_s."""
    ot = T0 + timedelta(minutes=k)
    picks = []
    for code, st in STATIONS.items():
        x, y, z = FRAME.to_local(st.latitude, st.longitude, st.elevation_m)
        for ph in "PS":
            t = travel_time(MODEL, ph, math.hypot(x - east, y - north), depth, -z)
            picks.append(Pick(code, f"FDSN:{code}_00_H_H_Z", ph, ot + timedelta(seconds=t)))
    lat, lon = FRAME.to_geo(east, north)
    origin = {"used_phase_count": 12, "used_station_count": 6, "azimuthal_gap_deg": 90.0, "min_distance_km": 1.2}
    return Located(f"ev{k}", 3, ot + timedelta(seconds=shift_s), lat, lon, depth, picks, origin)


def test_pairs_are_near_and_bounded() -> None:
    xyz = np.array([[0, 0, 1], [0.5, 0, 1], [0, 0.5, 1.2], [5, 5, 5], [5.1, 5, 5], [0.2, 0.2, 1]])
    assert select_pairs(xyz, 2.0, 20) == [(0, 1), (0, 2), (0, 5), (1, 2), (1, 5), (2, 5), (3, 4)]
    few = select_pairs(xyz, 2.0, 1)
    assert (3, 4) in few and all(sum(i in p for p in few) <= 3 for i in range(6))
    assert select_pairs(xyz[:1], 2.0, 20) == []
    grid = np.array([[i * 0.1, 0, 1] for i in range(50)])
    assert max(sum(i in p for p in select_pairs(grid, 10.0, 20)) for i in range(50)) <= 40


def test_catalogue_differential_times() -> None:
    a, b = event(0, 0.5, 0.2, 2.0), event(1, 0.7, 0.1, 2.3)
    b.picks = [p for p in b.picks if p.station != "XX_ST06"]
    dts = catalogue_dt(a, b, 0.7)
    assert len(dts) == 10 and ("XX_ST06", "P") not in dts
    st = STATIONS["XX_ST01"]
    x, y, z = FRAME.to_local(st.latitude, st.longitude, st.elevation_m)
    want = travel_time(MODEL, "P", math.hypot(x - 0.5, y - 0.2), 2.0, -z) - travel_time(
        MODEL, "P", math.hypot(x - 0.7, y - 0.1), 2.3, -z
    )
    assert dts[("XX_ST01", "P")].dt_s == pytest.approx(want, abs=1e-6) and dts[("XX_ST01", "P")].cc == 0.7


def test_lag_and_correlated_differential_time() -> None:
    dt = 0.01
    t = np.arange(0, 20, dt)

    def wavelet(at: float) -> np.ndarray:
        return np.exp(-(((t - at) / 0.06) ** 2)) * np.sin(2 * np.pi * 7 * (t - at))

    delay, cc = lag(wavelet(5.0), wavelet(5.037), dt, 0.15)
    assert delay == pytest.approx(0.037, abs=0.003) and cc > 0.95
    a, b = event(0, 0.5, 0.2, 2.0), event(1, 0.5, 0.2, 2.0)
    start = T0 - timedelta(seconds=5)
    wa, wb = {}, {}
    for p in a.picks:
        wa[(p.station, p.phase)] = (wavelet((p.time - start).total_seconds()), start, dt)
    for p in b.picks:
        # The second event's true onsets are 30 ms after its picks.
        s = start + timedelta(minutes=1)
        wb[(p.station, p.phase)] = (wavelet((p.time - s).total_seconds() + 0.03), s, dt)
    out = correlate_pair(a, b, wa, wb, V.relocation)
    assert len(out) == 12 and all(d.correlated and d.cc > 0.9 for d in out.values())
    assert all(d.dt_s == pytest.approx(-0.03, abs=0.004) for d in out.values())
    noise = {k: (np.random.default_rng(1).normal(size=len(t)), start, dt) for k in wa}
    assert correlate_pair(a, b, wa, noise, V.relocation) == {}


def test_growclust_inputs() -> None:
    events = [event(0, 0.5, 0.2, 2.0), event(1, 0.6, 0.2, 2.1)]
    datum = datum_km(V, STATIONS.values())
    assert datum == pytest.approx(2.93)
    pairs = {
        (0, 1): {
            ("XX_ST01", "P"): DiffTime("XX_ST01", "P", 0.0123, 0.85),
            ("XX_NOPE", "S"): DiffTime("XX_NOPE", "S", 0, 1),
        }
    }
    inp = write_inputs(V, events, STATIONS, pairs, datum, 20.0)
    ev = inp.events.splitlines()
    assert len(ev) == 2 and ev[0].split()[-1] == "1" and float(ev[0].split()[8]) == pytest.approx(2.0 + 2.93)
    assert inp.stations.splitlines()[0] == "S0000 -7.546200 100.436800" and inp.aliases["XX_ST01"] == "S0000"
    assert inp.xcor.splitlines() == ["#        1        2 0.000", "     S0000   0.01230 0.8500 P"]
    for want in ("1 12", "0.700 20.00 0.200", "30 2", "0. 27.93 0.15"):
        assert want in inp.control.splitlines()
    rows = [tuple(float(x) for x in ln.split()) for ln in model_file(MODEL, datum, 27.93).splitlines()]
    assert (
        rows[0][:2] == (0.0, 2.5) and rows[0][2] == pytest.approx(1.445, abs=1e-3) and rows[1][0] == pytest.approx(1.43)
    )
    assert rows[-1][0] == pytest.approx(27.93) and rows[-1][1] == 6.5
    assert all(a[0] <= b[0] for a, b in itertools.pairwise(rows))


def test_growclust_outputs() -> None:
    cat = parse_catalogue(CATALOGUE, 2.93)
    assert len(cat) == 2 and cat[0].number == 1 and cat[0].cluster_size == 15 and cat[1].cluster_size == 1
    assert cat[0].time == datetime(2026, 11, 28, 0, 59, 59, 987000, tzinfo=timezone.utc)
    assert cat[0].depth_km == pytest.approx(5.544 - 2.93) and cat[0].diff_p == 84 and cat[0].mad_h_km == 0.013
    boot = parse_boot = parse_bootstrap(BOOT, 2.93)
    assert boot[1].shape == (2, 3) and boot[1][0, 2] == pytest.approx(5.60659 - 2.93) and parse_boot[2].shape == (0, 3)
    assert covariance(boot[1]) is None  # too few resamples
    many = np.array([[-7.5415 + 0.0001 * i, 100.451 + 0.00005 * (i % 3), 2.6 + 0.01 * i] for i in range(10)])
    cov = covariance(many)
    assert cov is not None and cov.shape == (3, 3) and cov[1, 1] > cov[0, 0]
    e = event(0, 0.5, 0.2, 2.0)
    o = origin_for(cat[0], e, cov, V, datetime(2026, 11, 29, 3, tzinfo=timezone.utc))["origin"]
    assert o["method"] == "growclust-generic-andesitic-v1" and o["depth_km"] == pytest.approx(2.614)
    assert "relocated 2026-11-29T03:00Z, cluster of 15, 168 differential times" in o["earth_model"]
    assert o["semi_major_km"] >= o["semi_minor_km"] > 0 and o["used_station_count"] == 6
    mad = origin_for(cat[0], e, None, V, datetime(2026, 11, 29, tzinfo=timezone.utc))["origin"]
    assert mad["semi_major_km"] == pytest.approx(1.4826 * 0.013 / math.sqrt(2), abs=1e-3)
    assert mad["depth_uncertainty_km"] == pytest.approx(1.4826 * 0.023, abs=1e-3)


def rms(a: np.ndarray) -> tuple[float, float]:
    """Horizontal and depth RMS of position errors."""
    return float(np.sqrt((a[:, :2] ** 2).sum(1).mean())), float(np.sqrt((a[:, 2] ** 2).mean()))


needs_growclust = pytest.mark.skipif(not (TOOLS / "growclust").exists(), reason="GrowClust not built")


@needs_growclust
def test_growclust_tightens_a_perturbed_cluster(tmp_path: Path) -> None:
    rng = np.random.default_rng(1)
    true, events = [], []
    for k in range(15):
        e, n, d = 0.5 + rng.normal(0, 0.3), -0.3 + rng.normal(0, 0.3), 2.5 + rng.normal(0, 0.4)
        ev = event(k, e, n, d, shift_s=float(rng.normal(0, 0.05)))
        ev.latitude, ev.longitude = FRAME.to_geo(e + rng.normal(0, 0.3), n + rng.normal(0, 0.3))
        ev.depth_km = d + rng.normal(0, 0.5)
        true.append((e, n, d))
        events.append(ev)
    v = dataclasses.replace(V, relocation=dataclasses.replace(V.relocation, catalogue_cc=0.9, max_pair_km=3.0))
    res = relocate(v, events, STATIONS, tool=str(TOOLS / "growclust"))
    assert res.events == 15 and res.pairs > 50 and res.clusters == 1 and len(res.relocated) == 15

    def centred(a: np.ndarray) -> np.ndarray:
        out: np.ndarray = a - a.mean(axis=0)
        return out

    truth = centred(np.array(true))
    before = centred(np.array([[*FRAME.to_local(e.latitude, e.longitude, 0)[:2], e.depth_km] for e in events]))
    order = [int(e.id[2:]) for e, _ in res.relocated]
    after = np.array(
        [
            [*FRAME.to_local(o["origin"]["latitude"], o["origin"]["longitude"], 0)[:2], o["origin"]["depth_km"]]
            for _, o in res.relocated
        ]
    )
    after = centred(after) - truth[order]
    before -= truth
    (hb, zb), (ha, za) = rms(before), rms(after)
    print(
        f"relative error before {hb * 1000:.0f} m, {zb * 1000:.0f} m deep; after {ha * 1000:.0f} m, {za * 1000:.0f} m"
    )
    assert ha < hb / 3 and za < zb / 3 and ha < 0.1 and za < 0.1
    o = res.relocated[0][1]["origin"]
    assert (
        o["semi_major_km"] is not None
        and o["depth_uncertainty_km"] is not None
        and res.relocated[0][1]["arrivals"] == []
    )
