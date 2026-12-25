"""The Postgres store against a real database (TEST_POSTGRES_URL, a database that may be emptied)."""

from __future__ import annotations

import os
from datetime import date, datetime, timedelta, timezone

import pytest

from forecast.store import CcfDay, DvvRow, FitRow, PgStore, Recompute

URL = os.environ.get("TEST_POSTGRES_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="TEST_POSTGRES_URL not set")
T = datetime(2026, 11, 1, tzinfo=timezone.utc)


@pytest.fixture
def store() -> PgStore:
    import psycopg

    from forecast.migrate import MIGRATIONS

    with psycopg.connect(URL, autocommit=True) as c:
        c.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
        MIGRATIONS.up(c)
    return PgStore(URL)


def test_round_trip(store: PgStore) -> None:
    f = FitRow("ff-1", "v", "label", {"kind": "event_rate"}, {"bin_h": 6}, {"fits": {}}, "", "me", T)
    store.add_fit(f)
    assert store.fit("ff-1") == f
    assert [x.id for x in store.fits("v")] == ["ff-1"]
    assert store.delete_fit("ff-1") and not store.delete_fit("ff-1")
    d = date(2026, 11, 1)
    for i in range(3):
        store.put_ccf("v", "A-B", d + timedelta(days=i), "s", CcfDay(d + timedelta(days=i), 48, b"x"))
    store.put_ccf("v", "A-B", d, "s", CcfDay(d, 40, b"y"))
    assert store.ccf_days("v", "A-B", "s") == {d, d + timedelta(days=1), d + timedelta(days=2)}
    assert store.ccfs("v", "A-B", "s", d, d)[0] == CcfDay(d, 40, b"y")
    store.replace_dvv("v", "A-B", [DvvRow("A-B", d, 0.1, 0.9, 0.01)])
    store.replace_dvv("v", "A-B", [DvvRow("A-B", d, 0.2, 0.9, 0.01)])
    assert [r.dvv for r in store.dvv("v", None, d, d)] == [0.2]
    assert store.delete_ccfs("v", d + timedelta(days=1)) == 2
    store.request_recompute(Recompute("v", d + timedelta(days=5), "a", T))
    store.request_recompute(Recompute("v", d, "b", T + timedelta(minutes=1)))
    r = store.recompute("v")
    assert r is not None and r.from_day == d and r.requested_by == "b"
    store.done_recompute("v", T)
    assert store.recompute("v") is not None
    store.done_recompute("v", T + timedelta(minutes=1))
    assert store.recompute("v") is None
