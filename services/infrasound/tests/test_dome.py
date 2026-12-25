"""Dome profiles, rockfall and incandescence on synthetic frames, and linking rockfalls to seismic events."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import numpy as np
import pytest
from synth import T0, FakeImages, frame, minutes, scene

from infrasound.cameras import Invalid, parse
from infrasound.dome import Baseline, Roi, changed_fraction, decode, hot_pixels, metres_per_pixel, otsu, profile
from infrasound.pipeline import CameraProcessor, link
from infrasound.store import MemoryStore

W, H = 640, 360
BASE = Baseline(0.2, 0.7, 0.8, 0.7, 0.5)
SID = "FDSN:XX_ST01_CM_Y_I_V"


def test_otsu_parts_two_classes() -> None:
    v = np.r_[np.full(500, 40.0), np.full(500, 200.0)]
    assert 40 <= otsu(v) < 200


def test_profile_recovers_the_dome_height_and_grows_with_it() -> None:
    m = metres_per_pixel(W, 6000, 60)
    assert m == pytest.approx(2 * 6000 * np.tan(np.radians(30)) / W)
    small = profile(frame(scene(W, H, 0.2, 0.4, 0.7)), BASE, m, sky_bright=True)
    big = profile(frame(scene(W, H, 0.3, 0.45, 0.7)), BASE, m, sky_bright=True)
    assert small.height_m == pytest.approx(0.2 * H * m, abs=2 * m)
    assert big.height_m == pytest.approx(0.3 * H * m, abs=2 * m)
    assert big.volume_m3 > small.volume_m3 > 0 and big.area_m2 > small.area_m2
    assert small.quality > 0.8 and len(small.x_m) == len(small.h_m) == 96
    assert small.x_m[0] == pytest.approx(-0.3 * (W - 1) * m, rel=0.01)
    centre = small.h_m[len(small.h_m) // 2]
    assert centre > small.h_m[5] and small.h_m[0] == 0


def test_thermal_polarity_dark_sky() -> None:
    img = scene(W, H, 0.25, 0.4, 0.7, sky=20, rock=180)
    p = profile(frame(img, thermal=True), BASE, 1.0, sky_bright=False)
    assert p.height_m == pytest.approx(0.25 * H, abs=2)
    flat = profile(frame(np.full((H, W, 3), 90, dtype=np.uint8)), BASE, 1.0, sky_bright=True)
    assert flat.quality < 0.15


def test_rockfall_is_a_local_change_not_a_brightness_change() -> None:
    a = scene(W, H, 0.2, 0.4, 0.7)
    b = a.copy()
    b[230:250, 300:320] = 230
    roi = Roi("flank", "rockfall", 0.4, 0.55, 0.2, 0.2)
    assert changed_fraction(frame(a), frame(b), roi, 25) > 0.02
    brighter = np.clip(a.astype(int) + 40, 0, 255).astype(np.uint8)
    assert changed_fraction(frame(a), frame(brighter), roi, 25) == 0.0
    assert changed_fraction(frame(a), frame(a), roi, 25) == 0.0


def test_incandescence_is_glow_red_over_blue_on_visible_and_heat_on_thermal() -> None:
    img = scene(W, H, 0.2, 0.4, 0.7)
    roi = Roi("crater", "incandescence", 0.45, 0.4, 0.1, 0.1)
    assert hot_pixels(frame(img), roi, 120) == 0
    glow = img.copy()
    glow[150:160, 300:310] = [255, 80, 10]
    assert hot_pixels(frame(glow), roi, 120) == 100
    white = img.copy()
    white[150:160, 300:310] = 255
    assert hot_pixels(frame(white), roi, 120) == 0
    hot = scene(W, H, 0.2, 0.4, 0.7, sky=20, rock=60)
    hot[150:160, 300:310] = 255
    assert hot_pixels(frame(hot, thermal=True), roi, 200) == 100


def test_decode_reads_jpeg() -> None:
    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.fromarray(scene(64, 36, 0.2, 0.4, 0.7)).save(buf, format="JPEG")
    f = decode(buf.getvalue(), thermal=False)
    assert f.shape == (36, 64) and float(np.max(f.gray)) > 150


def cam(**over: Any) -> Any:
    body = {
        "volcano": "testvolcano",
        "label": "Crater",
        "kind": "visible",
        "baseline": {"x0": 0.2, "y0": 0.7, "x1": 0.8, "y1": 0.7, "search": 0.5},
        "distance_m": 6000,
        "hfov_deg": 60,
        "rois": [
            {"id": "flank", "name": "South flank", "kind": "rockfall", "x": 0.4, "y": 0.55, "w": 0.2, "h": 0.2},
            {"id": "crater", "name": "Crater", "kind": "incandescence", "x": 0.45, "y": 0.4, "w": 0.1, "h": 0.1},
        ],
        "levels": {"glow": 120},
        "profile_every_min": 10,
        "link_window_s": 60,
    }
    body.update(over)
    return parse(SID, body)


def test_camera_settings_rules() -> None:
    c = cam()
    assert c.sky == "bright" and c.levels.glow == 120 and c.levels.change == 25 and len(c.rois) == 2
    assert parse(SID, {"volcano": "v", "kind": "thermal"}).sky == "dark"
    assert parse(SID, c.body()) == c
    for bad in (
        {"volcano": "V!"},
        {"volcano": "v", "kind": "infrared"},
        {"volcano": "v", "baseline": {"x0": 0.5, "y0": 0.1, "x1": 0.52, "y1": 0.9}},
        {"volcano": "v", "rois": [{"id": "a", "kind": "rockfall", "x": 0.9, "y": 0.1, "w": 0.2, "h": 0.1}]},
        {"volcano": "v", "rois": [{"id": "a", "kind": "smoke", "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.1}]},
        {"volcano": "v", "levels": {"glow": 0}},
        {"volcano": "v", "colour": "red"},
    ):
        with pytest.raises(Invalid):
            parse(SID, bad)
    with pytest.raises(Invalid):
        parse("not-a-sid", {"volcano": "v"})


def test_camera_processor_series_and_links() -> None:
    store = MemoryStore()
    store.put_camera(cam(), 0, "test")
    imgs = FakeImages()
    for i in range(24):
        img = scene(W, H, 0.2 + 0.004 * i, 0.4, 0.7)
        if i == 7:
            img[230:250, 300:320] = 230
        if i >= 20:
            img[150:160, 300:310] = [255, 80, 10]
        imgs.add(SID, T0 + minutes(5 * i), frame(img))
    p = CameraProcessor(store, imgs)
    store.set_cursor(f"camera:{SID}", T0 - minutes(1))
    assert p.run(T0 + timedelta(hours=3)) == 24
    profs = store.profiles(SID, T0, T0 + timedelta(hours=3))
    assert len(profs) == 12 and profs[-1].height_m > profs[0].height_m and profs[-1].volume_m3 > profs[0].volume_m3
    dets = store.camera_detections(T0, T0 + timedelta(hours=3))
    rock = [d for d in dets if d.kind == "rockfall"]
    inc = [d for d in dets if d.kind == "incandescence"]
    assert [d.t for d in rock] == [T0 + minutes(35), T0 + minutes(40)]
    assert len(inc) == 4
    assert p.run(T0 + timedelta(hours=3)) == 0
    events = [{"id": "ev-9", "time": (T0 + minutes(35) + timedelta(seconds=20)).isoformat(), "type": "ROCKFALL"}]
    assert link(store, store.cameras(), lambda v, s, e: events, T0 + timedelta(hours=1)) == 1
    linked = [d for d in store.camera_detections(T0, T0 + timedelta(hours=3)) if d.event_id]
    assert [(d.event_id, d.event_type) for d in linked] == [("ev-9", "ROCKFALL")]
