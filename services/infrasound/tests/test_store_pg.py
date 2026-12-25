"""The Postgres stores against a real database (TEST_POSTGRES_URL, a database that may be emptied)."""

from __future__ import annotations

import os
from datetime import timedelta

import pytest
from synth import SID_V, T0, doc

from infrasound.cameras import parse as parse_camera
from infrasound.settings import Conflict as SettingsConflict
from infrasound.settings import PgSettings
from infrasound.store import CameraDetection, Conflict, DetectionRow, PgStore, ProfileRow, WindowRow

URL = os.environ.get("TEST_POSTGRES_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="TEST_POSTGRES_URL not set")


@pytest.fixture
def store() -> PgStore:
    import psycopg

    from infrasound.migrate import MIGRATIONS

    with psycopg.connect(URL, autocommit=True) as c:
        c.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
        MIGRATIONS.up(c)
    return PgStore(URL)


def test_round_trip(store: PgStore) -> None:
    store.ping()
    store.put_windows(
        [
            WindowRow("A", T0, 45.0, 340.0, 0.9, 0.01, 0.1, 0.3),
            WindowRow("A", T0 + timedelta(seconds=10), None, None, None, None, 0.01, 0.02),
        ]
    )
    store.put_windows([WindowRow("A", T0, 46.0, 341.0, 0.95, 0.01, 0.1, 0.3)])
    ws = store.windows("A", T0, T0 + timedelta(minutes=1))
    assert len(ws) == 2 and ws[0].baz_deg == 46.0 and ws[1].baz_deg is None
    d = DetectionRow(
        "A-1",
        "v",
        "A",
        "explosion",
        T0,
        T0 - timedelta(seconds=13),
        4.0,
        45.0,
        1.0,
        340.0,
        0.9,
        2.0,
        9.0,
        4.5,
        1.2e4,
        160.0,
    )
    store.put_detection(d)
    store.set_detection_event("A-1", "ev-1", "created")
    store.put_detection(d)
    got = store.detection("A-1")
    assert got is not None and got.event_id == "ev-1" and got.catalogue == "created" and got.asr == 1.2e4
    assert [
        x.id for x in store.detections(T0 - timedelta(hours=1), T0 + timedelta(hours=1), volcano="v", kind="explosion")
    ] == ["A-1"]
    assert store.detections(T0 - timedelta(hours=1), T0 + timedelta(hours=1), kind="degassing") == []
    store.set_cursor("array:A", T0, {"x": 1})
    assert store.cursor("array:A") == (T0, {"x": 1}) and store.cursor("nope") == (None, {})
    assert store.purge(T0 + timedelta(seconds=5)) == 1


def test_cameras_profiles_detections(store: PgStore) -> None:
    cam = parse_camera(
        SID_V, {"volcano": "v", "rois": [{"id": "a", "kind": "rockfall", "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2}]}
    )
    c1 = store.put_camera(cam, 0, "me")
    assert c1.version == 1 and c1.updated_by == "me" and store.camera(SID_V) == c1
    with pytest.raises(Conflict):
        store.put_camera(cam, 0, "me")
    assert store.put_camera(cam, 1, "you").version == 2 and [c.sid for c in store.cameras()] == [SID_V]
    with pytest.raises(Conflict):
        store.delete_camera(SID_V, 1)
    store.put_profile(ProfileRow(SID_V, T0, [0.0, 1.0], [2.0, 3.0], 3.0, 2.5, 10.0, 0.9, "ab"))
    p = store.profiles(SID_V, T0, T0 + timedelta(hours=1))
    assert len(p) == 1 and p[0].h_m == [2.0, 3.0]
    store.put_camera_detection(CameraDetection("d1", SID_V, "v", T0, "a", "rockfall", 0.01))
    store.put_camera_detection(CameraDetection("d1", SID_V, "v", T0, "a", "rockfall", 0.5))
    assert len(store.camera_detections(T0, T0 + timedelta(hours=1), unlinked=True)) == 1
    store.link_camera_detection("d1", "ev-1", "RF")
    assert store.camera_detections(T0, T0 + timedelta(hours=1), unlinked=True) == []
    assert store.camera_detections(T0, T0 + timedelta(hours=1), SID_V)[0].event_type == "RF"
    store.delete_camera(SID_V, 2)
    assert store.camera(SID_V) is None


def test_settings(store: PgStore) -> None:
    s = PgSettings(URL)
    assert s.write([("v", 0, doc())], "me", "first")[0].version == 1
    with pytest.raises(SettingsConflict):
        s.write([("v", 0, doc())], "me", "")
    s.write([("v", 1, None)], "me", "removed")
    assert s.current() == {} and [e.version for e in s.history("v")] == [2, 1]
