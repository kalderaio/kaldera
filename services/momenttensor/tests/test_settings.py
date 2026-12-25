"""The moment tensor settings and the elastic model below the free surface."""

from __future__ import annotations

import pytest
from conftest import VOLCANO

from momenttensor.library import Sampling, depth_node
from momenttensor.settings import density, tuning, tunings


def test_defaults_and_models() -> None:
    t = tuning("v", VOLCANO)
    assert t.enabled and t.band_hz == (0.1, 0.5) and t.channels == "HH?" and t.min_stations == 3
    assert [m.name for m in t.models] == ["testmodel", "other"]
    assert t.velocity_model().tag == "testmodel-v2" and t.velocity_model("other").name == "other"
    with pytest.raises(ValueError):
        t.velocity_model("nonesuch")
    bare = tuning("b", {})
    assert not bare.enabled and bare.inversion_type == "deviatoric" and bare.band_hz == (0.05, 0.5)
    assert bare.window_s == 60 and bare.max_distance_km == 50 and bare.max_time_shift_s == 2 and not bare.models
    homo = tuning("h", {"location": {"vp_km_s": 3.0, "vp_vs": 1.8}, "moment_tensor": {"model": "homogeneous"}})
    assert homo.velocity_model().name == "homogeneous"


def test_bad_settings_leave_the_volcano_out() -> None:
    bad = {"moment_tensor": {"inversion_type": "magic"}}
    assert tunings({"ok": VOLCANO, "bad": bad, "band": {"moment_tensor": {"band_hz": [1, 0.1]}}}).keys() == {"ok"}


def test_earth_below_the_free_surface() -> None:
    vm = tuning("v", VOLCANO).velocity_model()
    e = vm.earth(1.5)  # the surface 1.5 km above sea level cuts the first layer (top -3 km) to 2.5 km
    assert e.thickness_m == pytest.approx((2500.0, 5000.0))
    assert e.vp == pytest.approx((2600.0, 4200.0, 6000.0))
    assert e.vs[0] == pytest.approx(2600 / 1.8)
    assert 2000 < e.rho[0] < e.rho[1] < e.rho[2] < 2800
    assert e.qs[0] == pytest.approx(50 * 2600 / 1.8 / 1000) and e.qp[0] == pytest.approx(2 * e.qs[0])
    low = vm.earth(-2.0)  # a surface below the first interface drops that layer
    assert low.thickness_m == pytest.approx((4000.0,)) and low.vp[0] == pytest.approx(4200.0)
    assert density(2.6) == pytest.approx(2133, abs=15)


def test_sampling_and_nodes() -> None:
    s = Sampling.for_band((0.05, 0.5), 60)
    assert s.dt == pytest.approx(0.4) and s.n_pre == 25 and s.nt >= 1.6 * s.n_keep and s.f_max == pytest.approx(1.25)
    assert depth_node(100) == 500 and depth_node(3260) == 3500 and depth_node(3240) == 3000
