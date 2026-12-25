"""The Postgres store against a real database (TEST_POSTGRES_URL, a database that may be emptied), and the
migrations' lint without one."""

from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone

import pytest

from asl.migrate import MIGRATIONS
from asl.store import Calibration, DrRow, Location, PgStore

URL = os.environ.get("TEST_POSTGRES_URL", "")
T = datetime(2026, 11, 1, tzinfo=timezone.utc)


def test_migrations_lint() -> None:
    assert [m.version for m in MIGRATIONS.load()] == [1]


@pytest.mark.skipif(not URL, reason="TEST_POSTGRES_URL not set")
def test_round_trip() -> None:
    import psycopg

    with psycopg.connect(URL, autocommit=True) as c:
        c.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
        MIGRATIONS.up(c)
    store = PgStore(URL)
    loc = Location("v", T, 60, -7.5, 100.4, 10, 20, 2500, 12.5, 0.02, 6, 150, 90, 30, False, "sig", {"XX.A": 1.5})
    store.put_locations([loc, Location(**{**vars(loc), "time": T + timedelta(minutes=1), "a0": 13.0})])
    store.put_locations([Location(**{**vars(loc), "a0": 14.0})])
    rows = store.locations("v", T, T + timedelta(hours=1))
    assert [r.a0 for r in rows] == [14.0, 13.0] and rows[0].amplitudes == {"XX.A": 1.5}
    assert store.location_at("v", T + timedelta(minutes=5)).a0 == 13.0  # type: ignore[union-attr]
    store.put_dr([DrRow("v", "XX.A", T, 5.0, 2.0, 3000, True), DrRow("v", "XX.B", T, 4.0, 1.0, 3500, False)])
    assert [r.station for r in store.dr("v", T, T + timedelta(minutes=1))] == ["XX.A", "XX.B"]
    assert len(store.dr("v", T, T + timedelta(minutes=1), "XX.B")) == 1
    cal = Calibration("cal-1", "v", ["e1", "e2"], {"window_s": 5}, "queued", "pending", "me", T, previous={"XX.A": 1.0})
    store.put_calibration(cal)
    got = store.claim_calibration()
    assert got and got.status == "running" and store.claim_calibration() is None
    got.status, got.factors = "done", {"XX.A": {"factor": 1.2, "scatter_log10": 0.01, "events": 2}}
    store.put_calibration(got)
    assert store.calibrations("v")[0].factors["XX.A"]["factor"] == 1.2
    store.audit("me", "calibration.create", "calibrations/cal-1")
