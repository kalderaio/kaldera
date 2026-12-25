"""Settings documents: validation and the tuning they give."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from thermal.cli import seed
from thermal.settings import CAMERA, VOLCANO, Invalid, camera_tuning, validate, volcano_tuning
from thermal.store import MemoryStore

DOME = [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6]]


def test_volcano_documents() -> None:
    d = validate(VOLCANO, "volcano1", {"hotspots": {"radius_km": 12, "alarm": {"warning_vrp_mw": 80}}})
    t = volcano_tuning("volcano1", d)
    assert t.radius_km == 12 and t.alarm.warning_vrp_mw == 80 and t.alarm.new_within_h == 24 and t.anomaly_z == 4
    for bad, why in [
        ({"hotspots": {"radius_km": 500}}, "between"),
        ({"hotspots": {"min_confidence": "maybe"}}, "min_confidence"),
        ({"colour": 1}, "unknown"),
        ({"cameras": {"anomaly_z": "x"}}, "number"),
    ]:
        with pytest.raises(Invalid, match=why):
            validate(VOLCANO, "volcano1", bad)
    with pytest.raises(Invalid, match="volcano id"):
        validate(VOLCANO, "Volcano 1!", {})


def test_camera_documents_and_rois() -> None:
    d = validate(
        CAMERA,
        "FDSN:XX_ST01_CM_Y_I_T",
        {
            "label": "Crater",
            "rois": [{"id": "dome", "label": "Dome", "kind": "dome", "polygon": DOME, "threshold_c": 300}],
        },
    )
    t = camera_tuning("FDSN:XX_ST01_CM_Y_I_T", d)
    assert t.label == "Crater" and t.rois[0].metric == "p95" and t.rois[0].threshold_c == 300 and t.enabled
    assert t.roi("frame") is not None and t.roi("dome") == t.rois[0] and t.roi("nope") is None
    for doc, why in [
        ({"rois": [{"id": "frame", "polygon": DOME}]}, "not 'frame'"),
        ({"rois": [{"id": "a", "polygon": DOME}, {"id": "a", "polygon": DOME}]}, "twice"),
        ({"rois": [{"id": "a", "polygon": [[0, 0], [1, 1]]}]}, "3 to 64"),
        ({"rois": [{"id": "a", "polygon": [[0, 0], [1.5, 0], [1, 1]]}]}, "between"),
        ({"rois": [{"id": "a", "polygon": [[0.5, 0.5], [0.501, 0.5], [0.5, 0.501]]}]}, "too small"),
        ({"rois": [{"id": "a", "polygon": DOME, "kind": "lake"}]}, "kind"),
        ({"span_c": [100, 50]}, "above"),
        ({"palette": "rainbow"}, "palette"),
    ]:
        with pytest.raises(Invalid, match=why):
            validate(CAMERA, "s", doc)


def test_seed_on_first_start_only(tmp_path: Path) -> None:
    store = MemoryStore()
    p = tmp_path / "thermal.json"
    p.write_text(
        json.dumps(
            {
                "kind": "thermal.settings",
                "volcanoes": {"volcano1": {"hotspots": {"radius_km": 8}}},
                "cameras": {"FDSN:XX_ST01_CM_Y_I_T": {"rois": [{"id": "dome", "polygon": DOME}]}},
            }
        )
    )
    assert seed(store, p) and store.settings_current(VOLCANO)["volcano1"].updated_by == "seed"
    assert not seed(store, p)
    assert not seed(MemoryStore(), tmp_path / "missing.json")
    p.write_text(json.dumps({"kind": "other"}))
    with pytest.raises(Invalid):
        seed(MemoryStore(), p)


def test_repository_seed_validates() -> None:
    path = Path(__file__).resolve().parents[3] / "deploy/local/config/thermal.json"
    assert seed(MemoryStore(), path)
