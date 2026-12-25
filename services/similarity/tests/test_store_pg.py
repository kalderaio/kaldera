"""The Postgres store against a real database (TEST_POSTGRES_URL, a database that may be emptied)."""

from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone

import numpy as np
import pytest

from similarity.store import Channel, Detection, EventRow, Pair, PgStore, Run, Template, Trace, Window

URL = os.environ.get("TEST_POSTGRES_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="TEST_POSTGRES_URL not set")
T = datetime(2026, 11, 1, tzinfo=timezone.utc)


@pytest.fixture
def store() -> PgStore:
    import psycopg

    from similarity.migrate import MIGRATIONS

    with psycopg.connect(URL, autocommit=True) as c:
        c.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
        MIGRATIONS.up(c)
    return PgStore(URL)


def test_round_trip(store: PgStore) -> None:
    w = Window("XX.A", "FDSN:XX_A_00_H_H_Z", T, T, 100.0, False, np.arange(5.0))
    for i in ("a", "b", "c"):
        store.put_event(
            EventRow(i, "v", T + timedelta(minutes=ord(i)), 10, "VTB", 1.0, 2.0, None, None, None, 1, "s"), [w]
        )
    assert np.allclose(store.windows(["a"])["a"]["XX.A"].samples, np.arange(5.0))
    store.put_pairs([Pair("v", "a", "b", 0.9, 2, {"XX.A": 0.9}, {"XX.A": 0.01}), Pair("v", "b", "c", 0.6, 2, {}, {})])
    assert [p.b for p in store.pairs("v", 0.8)] == ["b"] and len(store.pairs_of("b")) == 2
    store.save_families("v", {"fam-1": {"a", "b"}}, {}, {"fam-1": "a"})
    assert store.members("fam-1") == ["a", "b"] and store.memberships("v") == {"a": "fam-1", "b": "fam-1"}
    store.save_families("v", {"fam-1": {"a", "b", "c"}}, {}, {"fam-1": "a"})
    store.save_families("v", {"fam-2": {"b", "c"}}, {"fam-1": "fam-2"}, {"fam-2": "b"})
    assert [f.id for f in store.families("v")] == ["fam-2"] and store.family("fam-1").merged_into == "fam-2"  # type: ignore[union-attr]
    store.patch_family("fam-2", "lbl", None, "me")
    assert store.family("fam-2").label == "lbl"  # type: ignore[union-attr]
    store.delete_event("c")
    assert store.members("fam-2") == ["b"] and store.pairs_of("c") == []
    store.set_magnitude("a", 2.5)
    assert store.event("a").magnitude == 2.5  # type: ignore[union-attr]

    tpl = Template(
        "tpl-1",
        "v",
        "t",
        "family",
        "fam-2",
        None,
        True,
        T,
        15,
        100,
        "s",
        [Channel("XX.A", "sid", 0.5, np.ones(3))],
        "me",
        T,
        T,
    )
    store.put_template(tpl)
    assert store.template("tpl-1").channels[0].offset_s == 0.5  # type: ignore[union-attr]
    assert not store.update_template("tpl-1", None, False).active
    r = Run("run-1", "v", "batch", ["tpl-1"], T, T + timedelta(hours=1), False, "queued", "me", T)
    store.put_run(r)
    assert store.claim_run().id == "run-1" and store.claim_run() is None  # type: ignore[union-attr]
    assert store.update_run("run-1", status="done", stats={"created": 1}).stats == {"created": 1}
    d = Detection("det-1", "run-1", "tpl-1", "v", "fam-2", T, 0.9, 0.4, 0.05, 2, {}, 1.1, None, "recorded", T)
    assert store.add_detection(d, 10) and not store.add_detection(d, 10)
    store.set_outcome("det-1", "ev", "created")
    assert store.detections(volcano="v")[0].outcome == "created"
    store.put_trace(Trace("run-1", "tpl-1", T, 1.0, 0.4, np.array([0.1, 0.5])))
    assert np.allclose(store.traces("run-1", "tpl-1", T, T + timedelta(hours=1))[0].values, [0.1, 0.5], atol=1e-3)
    store.open_alarm("k", "v", "fam-2", 5, T)
    store.open_alarm("k", "v", "fam-2", 7, T)
    store.close_alarm("k", T + timedelta(hours=1))
    h = store.alarm_history("v")
    assert len(h) == 1 and h[0].peak == 7 and h[0].ended_at is not None
    store.delete_template("tpl-1")
    assert store.template("tpl-1") is None
