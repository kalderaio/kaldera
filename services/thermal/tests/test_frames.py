"""Temperatures from radiometric and palette frames, and ROI statistics."""

from __future__ import annotations

import io
from datetime import datetime, timedelta

import numpy as np
import pytest
from numpy.typing import NDArray
from PIL import Image
from synth import DOME, T0, scene

from thermal.analysis import baseline, frame_samples, mask, roi_stats
from thermal.frames import FrameError, decode, encode_palette_jpeg, frame_meta, palette_lut
from thermal.settings import CameraTuning, VolcanoTuning, camera_tuning, volcano_tuning
from thermal.store import FrameRow, MemoryStore, Sample

CAM = camera_tuning("FDSN:XX_ST01_CM_Y_I_T", None)


def test_palette_jpeg_round_trip_within_a_few_degrees() -> None:
    t = scene(1, 300.0)
    data = encode_palette_jpeg(t, 0.0, 400.0)
    assert frame_meta(data) == {"palette": "ironbow", "min": "0", "max": "400"}
    th = decode(data, CAM)
    assert th.source == "palette" and th.temps.shape == t.shape
    inner = (slice(28, 32), slice(36, 44))
    assert abs(float(np.median(th.temps[inner])) - 300.0) < 6
    assert abs(float(np.median(th.temps[:10])) - 20.0) < 6


def test_palette_needs_a_span_from_the_frame_or_the_settings() -> None:
    lut = palette_lut("white_hot").astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(lut[np.full((10, 10), 128)]).save(buf, format="JPEG")
    with pytest.raises(FrameError, match="span"):
        decode(buf.getvalue(), CAM)
    cam = camera_tuning("x", {"palette": "white_hot", "span_c": [0, 100]})
    assert abs(float(decode(buf.getvalue(), cam).temps.mean()) - 50) < 2


def test_radiometric_pgm_and_tiff() -> None:
    counts = np.full((4, 5), 37315, dtype=">u2")
    pgm = b"P5\n5 4\n65535\n" + counts.tobytes()
    th = decode(pgm, CAM)
    assert th.source == "radiometric" and np.allclose(th.temps, 100.0, atol=0.01)
    buf = io.BytesIO()
    Image.fromarray(np.full((4, 5), 250.5, dtype=np.float32)).save(buf, format="TIFF")
    assert np.allclose(decode(buf.getvalue(), CAM).temps, 250.5)
    with pytest.raises(FrameError):
        decode(b"not an image", CAM)
    jpg = encode_palette_jpeg(scene(0, 100), 0, 200)
    with pytest.raises(FrameError, match="radiometric"):
        decode(jpg, camera_tuning("x", {"input": "radiometric"}))


def test_roi_mask_and_stats() -> None:
    m = mask(((0.4, 0.4), (0.6, 0.4), (0.6, 0.6), (0.4, 0.6)), 60, 80)
    assert m.shape == (60, 80) and 100 < m.sum() < 400 and m[30, 40] and not m[5, 5]
    t = scene(2, 300.0)
    whole = roi_stats(t, None)
    dome = roi_stats(t, camera_tuning("x", {"rois": [{"id": "dome", "polygon": DOME}]}).rois[0])
    assert whole is not None and dome is not None
    assert whole.max_c == pytest.approx(300.0) and whole.mean_c < 50
    assert dome.p95_c == pytest.approx(300.0) and dome.mean_c > 100


def test_baseline_and_anomaly() -> None:
    med, spread = baseline([100.0, 101.0, 99.0, 100.0, 100.5])
    assert med == 100.0 and spread == pytest.approx(0.741, abs=0.01)
    assert baseline([5.0] * 10) == (5.0, 0.5)
    store = MemoryStore()
    cam = camera_tuning("s", {"rois": [{"id": "dome", "polygon": DOME, "metric": "p95"}]})
    vt = volcano_tuning("v", {"cameras": {"min_baseline": 5, "anomaly_z": 4}})
    for i in range(8):
        at = T0 + timedelta(minutes=10 * i)
        store.put_frame(*_frame(store, cam, vt, scene(i, 150.0 + i % 2), at))
    hot = frame_samples(store, cam, vt, scene(9, 320.0), T0 + timedelta(hours=2), "sha")
    d = next(s for s in hot if s.roi == "dome")
    assert d.anomalous and d.z is not None and d.z > 4 and d.baseline_c == pytest.approx(150.5, abs=1)
    first = frame_samples(MemoryStore(), cam, vt, scene(0, 150.0), T0, "sha")
    assert all(s.baseline_c is None and not s.anomalous for s in first)


def _frame(
    store: MemoryStore, cam: CameraTuning, vt: VolcanoTuning, t: NDArray[np.float32], at: datetime
) -> tuple[FrameRow, list[Sample]]:
    samples: list[Sample] = frame_samples(store, cam, vt, t, at, f"sha-{at.isoformat()}")
    return FrameRow(cam.sid, f"sha-{at.isoformat()}", at, "ok"), samples
