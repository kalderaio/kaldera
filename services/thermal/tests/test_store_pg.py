"""The Postgres store against a real database (TEST_POSTGRES_URL, a database that may be emptied)."""

from __future__ import annotations

import os
from datetime import date, datetime, timedelta, timezone

import pytest

from thermal.settings import CAMERA, Conflict
from thermal.store import Dataset, Epoch, FrameRow, Hotspot, ImportRow, PgStore, Sample

URL = os.environ.get("TEST_POSTGRES_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="TEST_POSTGRES_URL not set")
T = datetime(2026, 11, 1, tzinfo=timezone.utc)


@pytest.fixture
def store() -> PgStore:
    import psycopg

    from thermal.migrate import MIGRATIONS

    with psycopg.connect(URL, autocommit=True) as c:
        c.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
        MIGRATIONS.up(c)
    return PgStore(URL)


def test_round_trip(store: PgStore) -> None:
    store.ping()
    e = store.settings_write(CAMERA, "s", 0, {"rois": []}, "me", "first")
    assert e.version == 1 and store.settings_current(CAMERA)["s"].doc == {"rois": []}
    with pytest.raises(Conflict):
        store.settings_write(CAMERA, "s", 0, {}, "me", "")
    store.settings_write(CAMERA, "s", 1, None, "me", "removed")
    assert store.settings_current(CAMERA) == {} and len(store.settings_history(CAMERA, "s")) == 2

    s = Sample("s", "dome", T, "sha", 300.0, 200.0, 290.0, 150.0, 2.0, 70.0, True)
    store.put_frame(FrameRow("s", "sha", T, "ok", "palette", 10.0, 300.0), [s])
    store.put_frame(FrameRow("s", "sha", T + timedelta(minutes=1), "failed", error="x"), [])
    assert store.frame_seen("s", "sha", T) and not store.frame_seen("s", "sha", T + timedelta(minutes=2))
    assert store.last_frame_at("s") == T + timedelta(minutes=1)
    assert [f.status for f in store.frames("s", T, T + timedelta(hours=1))] == ["failed", "ok"]
    assert store.samples("s", "dome", T, T + timedelta(hours=1)) == [s] and store.latest_samples("s")["dome"] == s

    h = Hotspot("hs-1", "v", "VIIRS", "Suomi NPP", T, -7.0, 100.0, 0.5, 360.0, 50.0, "high", "N", "imp-1")
    assert store.put_hotspots([h, h]) == 1 and store.put_hotspots([h]) == 0
    assert store.hotspots("v", T, T + timedelta(hours=1)) == [h]
    store.put_import(ImportRow("imp-1", "file", "f.csv", 3, 1, 1, 0, 2, ["line 2: x"], "me", T))
    assert store.imports()[0].errors == ["line 2: x"]

    ds = Dataset(
        "insar-1", "v", "t", "displacement", "mm", "", None, 39.0, 1, 2, 3, 4, 10, 10, 10, 10, "", "f", "me", T
    )
    store.put_dataset(ds, [Epoch("insar-1", 0, None, date(2024, 1, 1), "r", "g", 0.0, 1.0, 0.0, 1.0, 0.9)])
    assert store.dataset("insar-1") == ds and store.datasets("v") == [ds] and store.epochs("insar-1")[0].valid == 0.9
    assert store.delete_dataset("insar-1") and store.epochs("insar-1") == []

    store.open_alarm("k", "v", "hotspot", "v", 1.0, T)
    store.open_alarm("k", "v", "hotspot", "v", 5.0, T + timedelta(minutes=1))
    store.close_alarm("k", T + timedelta(minutes=2))
    store.open_alarm("k", "v", "hotspot", "v", 2.0, T + timedelta(minutes=3))
    hist = store.alarm_history("v")
    assert [(a.peak, a.ended_at is None) for a in hist] == [(2.0, True), (5.0, False)]
