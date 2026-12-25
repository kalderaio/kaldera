"""Locating as an analyst asks: picks on, off and weighted, a fixed depth, another of the volcano's models; nothing
stored."""

from __future__ import annotations

import math
from datetime import timedelta
from typing import Any

import pytest
from test_locator import FRAME, STATIONS, synthetic
from test_nonlinloc import LAYERS, needs_tools, nll, settings  # noqa: F401 (nll is a fixture)
from test_nonlinloc import synthetic as layered_synthetic

from locator.config import from_volcano
from locator.locate import Pick
from locator.nonlinloc import Locator
from locator.trial import Options, TrialError, locate_trial

_HOMOGENEOUS = from_volcano(
    {"id": "v1", "location": {"summit": {"lat": -7.5407, "lon": 100.4457, "elevation_m": 2930}, "vp_km_s": 2.5}}
)
assert _HOMOGENEOUS is not None
HOMOGENEOUS = _HOMOGENEOUS
FASTER = [{**la, "vp_km_s": la["vp_km_s"] * 1.1} for la in LAYERS]
LAYERED = settings(models=[{"name": "faster", "layers": FASTER}])


def offset(picks: list[Pick], i: int, s: float) -> list[Pick]:
    p = picks[i]
    return [*picks[:i], Pick(p.station, p.sid, p.phase, p.time + timedelta(seconds=s)), *picks[i + 1 :]]


def error_km(loc: dict[str, Any], east: float, north: float, depth: float) -> tuple[float, float]:
    o = loc["origin"]
    x, y, _ = FRAME.to_local(o["latitude"], o["longitude"], 0)
    return math.hypot(x - east, y - north), abs(o["depth_km"] - depth)


def test_models_of_a_volcano() -> None:
    assert list(LAYERED.models) == ["generic-andesitic", "faster"]
    assert LAYERED.in_model(None) is LAYERED and LAYERED.in_model("generic-andesitic") is LAYERED
    other = LAYERED.in_model("faster")
    assert other.nonlinloc and other.model is not None and other.model.name == "faster"
    assert not LAYERED.in_model("homogeneous").nonlinloc
    with pytest.raises(ValueError):
        LAYERED.in_model("nope")
    for bad in ([{"name": "faster", "layers": FASTER}] * 2, [{"name": "homogeneous", "layers": FASTER}]):
        with pytest.raises(ValueError):
            settings(models=bad)


def test_homogeneous_with_a_pick_turned_off() -> None:
    picks = offset(synthetic(0.8, -0.5, 1.5), 3, 1.0)
    bad = picks[3]
    loc = locate_trial(HOMOGENEOUS, picks, {(bad.station, bad.phase): 0.0}, STATIONS, Options(), None)
    h, v = error_km(loc, 0.8, -0.5, 1.5)
    assert h < 0.06 and v < 0.06
    o = loc["origin"]
    assert o["used_phase_count"] == 11 and o["method"] == "grid-l2-homogeneous-v1" and o["rms_s"] < 0.01
    off = next(a for a in loc["arrivals"] if a["sid"] == bad.sid and a["phase"] == bad.phase)
    assert off["weight"] == 0 and off["residual_s"] == pytest.approx(1.0, abs=0.03)
    assert len(loc["arrivals"]) == 12 and loc["warnings"] == []
    assert loc["options"] == {
        "model": "homogeneous",
        "depth_km": None,
        "weights": [{"sid": bad.sid, "phase": bad.phase, "weight": 0.0}],
    }


def test_homogeneous_fixed_depth_and_weights() -> None:
    picks = synthetic(0.3, 0.2, 2.0, noise=0.02, seed=3)
    loc = locate_trial(HOMOGENEOUS, picks, {}, STATIONS, Options(depth_km=3.0), None)
    o = loc["origin"]
    assert o["depth_km"] == pytest.approx(3.0) and o["depth_type"] == "operator assigned"
    assert o["depth_uncertainty_km"] is None
    heavy = {(p.station, p.phase): 5.0 for p in picks if p.phase == "P"}
    weighted = locate_trial(HOMOGENEOUS, picks, heavy, STATIONS, Options(), None)
    assert len(weighted["options"]["weights"]) == 6


def test_refusals() -> None:
    picks = synthetic(0.0, 0.0, 1.0)
    off = {(p.station, p.phase): 0.0 for p in picks[:9]}
    for weight, options in (
        (off, Options()),
        ({(picks[0].station, "P"): 11.0}, Options()),
        ({}, Options(model="nope")),
        ({}, Options(depth_km=40.0)),
    ):
        with pytest.raises(TrialError):
            locate_trial(HOMOGENEOUS, picks, weight, STATIONS, options, None)
    with pytest.raises(TrialError):
        locate_trial(LAYERED, picks, {}, STATIONS, Options(), None)  # NonLinLoc needed and missing


@needs_tools
def test_nonlinloc_with_an_outlier_turned_off_and_a_fixed_depth(nll: Locator) -> None:  # noqa: F811
    assert LAYERED.model is not None
    picks = offset(layered_synthetic(LAYERED.model, 0.5, 0.3, 2.5), 4, 1.5)
    bad = picks[4]
    loc = locate_trial(LAYERED, picks, {(bad.station, bad.phase): 0}, STATIONS, Options(), nll)
    h, v = error_km(loc, 0.5, 0.3, 2.5)
    assert h < 0.3 and v < 0.5 and loc["origin"]["used_phase_count"] == 11
    off = next(a for a in loc["arrivals"] if a["sid"] == bad.sid and a["phase"] == bad.phase)
    assert off["weight"] == 0 and off["residual_s"] == pytest.approx(1.5, abs=0.15)
    fixed = locate_trial(LAYERED, picks, {(bad.station, bad.phase): 0}, STATIONS, Options(depth_km=4.0), nll)
    assert (
        fixed["origin"]["depth_km"] == pytest.approx(4.0, abs=0.1) and fixed["origin"]["rms_s"] > loc["origin"]["rms_s"]
    )
    other = locate_trial(LAYERED, picks, {}, STATIONS, Options(model="faster"), nll)
    assert other["origin"]["method"] == "nonlinloc-faster-v1" and other["options"]["model"] == "faster"
    half = locate_trial(LAYERED, picks, {}, STATIONS, Options(model="homogeneous"), nll)
    assert half["origin"]["method"] == "grid-l2-homogeneous-v1"
