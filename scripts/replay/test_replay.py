"""The replay's own logic, on made-up tables: no download and no NonLinLoc needed."""

from __future__ import annotations

import math
from itertools import pairwise
from pathlib import Path

import compare
import dataset as ds
import pytest
from catalogue import KM_PER_DEG, Quake, load, quakeml
from locator.config import from_volcano
from obspy import read_events

T0 = ds.START.timestamp + 100


def write_tables(folder: Path) -> None:
    """Two events of the volcano, and three that are too far, too deep and too early."""
    lat, lon, _ = ds.SUMMIT
    origins = [
        (lat, lon, -1.5, T0 + 60, 2),
        (lat + 0.01, lon, 2.0, T0, 1),
        (lat + 1, lon, 2.0, T0, 3),
        (lat, lon, 90.0, T0, 4),
        (lat, lon, 2.0, ds.START.timestamp - 1, 5),
    ]
    (folder / "origin.txt").write_text("".join(f"{a} {b} {z} {t} {i} {i} 2009081 2\n" for a, b, z, t, i in origins))
    (folder / "netmag.txt").write_text("9 - 1 1 ml 4 0.80 -1.00\n9 - 2 2 ml 4 -999.00 -1.00\n9 - 3 3 ml 4 2.0 -1.00\n")
    (folder / "assoc.txt").write_text(
        "".join(
            f"{arid} {orid} REF {ph} 9.99 0.1 -999.00 48.00 0.09 {used} -999.0\n"
            for arid, orid, ph, used in ((11, 1, "S", "n"), (12, 1, "P", "d"), (13, 3, "P", "d"))
        )
    )
    (folder / "arrival.txt").write_text(
        "".join(
            f"REF {t} {arid} 2009081 -1 -1 EHZ {ph} - {sigma} -1.00\n"
            for t, arid, ph, sigma in ((T0 + 2, 11, "S", 0.35), (T0 + 1, 12, "P", -1.0), (T0 + 1, 13, "P", 0.07))
        )
    )


def test_load_keeps_the_volcanos_events_and_their_picks(tmp_path: Path) -> None:
    write_tables(tmp_path)
    first, second = load(tmp_path)
    assert (first.id, first.ml, second.id, second.ml) == ("1", 0.8, "2", None)
    assert [(p.phase, p.sigma, p.used) for p in first.phases] == [("P", None, True), ("S", 0.35, False)]
    assert first.first_p == T0 + 1
    assert second.first_p == second.time


def test_quakeml_keeps_depth_in_metres_and_the_picks(tmp_path: Path) -> None:
    write_tables(tmp_path)
    path = tmp_path / "out.xml"
    quakeml(load(tmp_path)).write(str(path), format="QUAKEML")
    a, b = read_events(str(path))
    assert a.preferred_origin().depth == 2000
    assert b.preferred_origin().depth == -1500
    assert a.preferred_magnitude().mag == 0.8
    assert [p.phase_hint for p in a.picks] == ["P", "S"]
    assert [x.time_weight for x in a.preferred_origin().arrivals] == [1.0, 0.0]


def test_nearest() -> None:
    assert compare.nearest([1.0, 5.0], 4.0) == 1.0
    assert compare.nearest([1.0, 5.0], 0.0) == 1.0
    assert compare.nearest([1.0, 5.0], 9.0) == -4.0
    assert compare.nearest([], 1.0) == math.inf
    assert compare.bisect_nearest([1.0, 5.0], 4.0) == 1


def test_match_separates_own_inside_and_missed() -> None:
    quakes = [Quake(str(t), t, 0, 0, 0) for t in (100.0, 120.0, 300.0)]
    got = compare.match(quakes, [{"time": 101.0, "duration": 40.0}])
    assert got == {"own": 1, "inside": 1, "missed": 1}
    close = [Quake(str(t), t, 0, 0, 0) for t in (100.0, 102.0)]
    one = [{"time": 101.0, "duration": 5.0}]
    assert compare.match(close, one) == {"own": 1, "inside": 1}


def test_offsets_are_ours_minus_published() -> None:
    lat, lon, _ = ds.SUMMIT
    q = Quake("1", T0, lat, lon, 1.0)
    ours = {
        "latitude": lat + 1 / KM_PER_DEG,
        "longitude": lon,
        "depth_km": 3.0,
        "time": str(ds.START + 100.5),
        "semi_major_km": 1.0,
        "depth_uncertainty_km": 0.5,
    }
    got = compare.offsets([q, q], [ours, None])
    assert (got["events"], got["located"], got["within_2_sigma"]) == (2, 1, 0)
    assert got["north_km"]["median"] == pytest.approx(1.0)
    assert got["depth_km"]["median"] == pytest.approx(2.0)
    assert got["time_s"]["median"] == pytest.approx(0.5)


def test_the_volcanos_settings_are_ones_the_locator_takes() -> None:
    v = from_volcano(ds.volcano())
    assert v is not None and v.nonlinloc


def test_blocks_cover_the_window_and_its_margins() -> None:
    b = ds.blocks()
    assert b[0][0] == ds.START - ds.MARGIN
    assert b[-1][1] == ds.END + ds.MARGIN
    assert all(x[1] == y[0] for x, y in pairwise(b))
