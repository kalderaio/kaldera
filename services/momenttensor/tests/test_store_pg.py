"""The Postgres store against a real database (TEST_POSTGRES_URL, a database that may be emptied)."""

from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone

import pytest

from momenttensor.migrate import MIGRATIONS
from momenttensor.store import Fit, PgStore, Run

URL = os.environ.get("TEST_POSTGRES_URL", "")
T = datetime(2026, 11, 20, tzinfo=timezone.utc)


def test_migrations_load_and_pass_lint() -> None:
    ms = MIGRATIONS.load()
    assert [m.version for m in ms] == list(range(1, len(ms) + 1))


@pytest.fixture
def store() -> PgStore:
    if not URL:
        pytest.skip("TEST_POSTGRES_URL not set")
    import psycopg

    with psycopg.connect(URL, autocommit=True) as c:
        c.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
        MIGRATIONS.up(c)
    return PgStore(URL)


def test_runs_claim_and_finish(store: PgStore) -> None:
    store.put_run(Run("mtr_1", "ev1", "main", "v", "a@x", T, {"band_hz": [0.1, 0.5]}, origin_id="or1"))
    store.put_run(Run("mtr_2", "ev1", "main", "v", "a@x", T + timedelta(seconds=1), automatic=True, origin_id="or1"))
    assert store.has_run("ev1", "or1") and not store.has_run("ev1", "or2")
    first = store.claim_run()
    assert first is not None and first.id == "mtr_1" and first.status == "running"
    assert first.options == {"band_hz": [0.1, 0.5]}
    fit = Fit("FDSN:XX_S0__H_H", "Z", T, 2.5, [0.0, 1e-6], [0.0, 9e-7], 80.0, 0.4)
    done = store.finish(
        "mtr_1", [fit], status="done", moment_tensor_id="mt1", result={"mw": 3.0}, benchmark={"seconds": 1.5}
    )
    assert done.status == "done" and done.result == {"mw": 3.0} and done.finished_at is not None
    assert store.fits("mtr_1") == [fit]
    second = store.claim_run()
    assert second is not None and second.id == "mtr_2" and second.automatic
    assert store.claim_run() is None
    store.finish("mtr_2", [], status="failed", error="no data")
    assert [r.id for r in store.runs("ev1")] == ["mtr_2", "mtr_1"]
    assert store.run("nope") is None
