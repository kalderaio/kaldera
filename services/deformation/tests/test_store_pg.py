"""The Postgres store and migrations, in a schema of their own (TEST_POSTGRES_URL; skipped without it)."""

from __future__ import annotations

import os
import secrets
from collections.abc import Iterator
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from kaldera.service.migrate import MigrationError, Migrations

from deformation.migrate import MIGRATIONS
from deformation.store import Conflict, Event, Measurement, ModelRow, PgStore, Solution, TiltDay

URL = os.environ.get("TEST_POSTGRES_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="TEST_POSTGRES_URL not set")
T = datetime(2026, 5, 1, 12, tzinfo=timezone.utc)


@pytest.fixture
def pg() -> Iterator[tuple[PgStore, str]]:
    import psycopg

    schema = f"test_{secrets.token_hex(4)}"
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute(f"CREATE SCHEMA {schema}")
    sep = "&" if "?" in URL else "?"
    url = f"{URL}{sep}options=-csearch_path%3D{schema}"
    try:
        with psycopg.connect(url, autocommit=True) as c:
            assert MIGRATIONS.up(c) == [1]
            assert MIGRATIONS.up(c) == []
            MIGRATIONS.check(c)
        yield PgStore(url), url
    finally:
        with psycopg.connect(URL, autocommit=True) as c:
            c.execute(f"DROP SCHEMA {schema} CASCADE")


def sol(day: date, product: str = "rapid", e: float = 1.0) -> Solution:
    return Solution(
        "ST01",
        day,
        product,
        "pride",
        e,
        2.0,
        3.0,
        1.0,
        1.0,
        3.0,
        0.9,
        8.0,
        25,
        2880,
        "PRIDE PPP-AR",
        "3",
        {"source": "mirror"},
        T,
        (1.0, 2.0, 3.0),
    )


def test_solutions_final_over_rapid_and_versions(pg: tuple[PgStore, str]) -> None:
    st, _ = pg
    v0 = st.version()
    d = date(2026, 4, 1)
    assert st.put_solutions([sol(d), sol(d + timedelta(days=1))]) == 2
    assert st.version() == v0 + 1
    assert st.put_solution(sol(d, "final", 5.0)) is True
    assert st.put_solution(sol(d, "rapid", 9.0)) is False
    got = st.solutions("ST01")
    assert [(s.day, s.product, s.e) for s in got] == [(d, "final", 5.0), (d + timedelta(days=1), "rapid", 1.0)]
    assert got[0].xyz == (1.0, 2.0, 3.0) and got[0].products == {"source": "mirror"}
    assert st.latest_solutions()["ST01"].day == d + timedelta(days=1)
    assert st.rapid_days(date(2026, 5, 1)) == [("ST01", d + timedelta(days=1))]
    assert st.set_reference("ST01", (1.0, 2.0, 3.0)) == (1.0, 2.0, 3.0)
    assert st.set_reference("ST01", (9.0, 9.0, 9.0)) == (1.0, 2.0, 3.0)
    st.put_tilt(TiltDay("ST01", d, 1.0, 2.0, None, 86400, "dataapi", T))
    assert st.tilt("ST01")[0].temperature is None
    st.set_meta("k", "v")
    assert st.meta("k") == "v"


def test_events_measurements_models(pg: tuple[PgStore, str]) -> None:
    import psycopg

    st, url = pg
    e = Event("e1", "earthquake", T, [], "Quake", "", True, "a@x", T, T, "v1")
    st.put_event(e, "a@x", "event.create")
    with pytest.raises(Conflict):
        st.put_event(replace(e, id="e2", stations=["ST01"], at=T + timedelta(hours=3)), "a@x", "event.create")
    st.put_event(replace(e, id="e3", step=False), "a@x", "event.create")
    st.put_event(replace(e, id="k1", volcano="v2"), "a@x", "event.create")
    assert [x.id for x in st.events("v1")] == ["e1", "e3"] and st.event("e1") == e
    assert [x.id for x in st.events("v2")] == ["k1"]
    assert st.delete_event("e3", "a@x") and not st.delete_event("e3", "a@x")
    m = Measurement("m1", "cha-rf1", T, 4567.1, 3.0, None, 880.0, "2026-05", "", "a@x", "manual")
    assert st.put_measurement(m, "a@x") and not st.put_measurement(m, "a@x")
    assert st.measurements("cha-rf1") == [m]
    assert st.delete_measurement("cha-rf1", "m1", "a@x") and st.measurements("cha-rf1") == []
    assert st.measurement("m1") is not None and st.measurement("m1").deleted  # type: ignore[union-attr]
    r1 = ModelRow("r1", {"source": {"dv_m3_per_yr": 1}}, "One", "", False, T, "v1")
    r2 = ModelRow("r2", {"source": {"dv_m3_per_yr": 2}}, "Two", "", False, T + timedelta(hours=1), "v1")
    k1 = ModelRow("k1", {"source": {"dv_m3_per_yr": 3}}, "Other Volcano", "", False, T, "v2")
    for row in (r1, r2, k1):
        st.put_model(row, "a@x", "model.run")
    assert st.prefer_model("k1", "b@x") is not None
    assert st.prefer_model("r1", "b@x") is not None and st.prefer_model("r2", "b@x") is not None
    assert [x.id for x in st.models("v1") if x.preferred] == ["r2"] and st.models("v1")[0].id == "r2"
    assert [(x.id, x.preferred) for x in st.models("v2")] == [("k1", True)]
    with pytest.raises(Conflict):
        st.delete_model("r2", "a@x")
    assert st.delete_model("r1", "a@x") and st.prefer_model("nope", "b@x") is None
    st.put_event(replace(e, id="d1", step=False), "a@x", "event.create", via="service:assistant")
    with psycopg.connect(url) as c:
        rows = c.execute("SELECT actor, via, action FROM audit WHERE resource LIKE '%/events/d1'").fetchall()
    assert rows == [("a@x", "service:assistant", "event.create")]


def test_drift_is_refused(pg: tuple[PgStore, str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import psycopg

    _, url = pg
    changed = tmp_path / "0001_deformation.sql"
    changed.write_text((MIGRATIONS.directory / "0001_deformation.sql").read_text() + "\n-- edited\n")
    monkeypatch.setattr(MIGRATIONS, "directory", tmp_path)
    with psycopg.connect(url, autocommit=True) as c, pytest.raises(MigrationError, match="was changed"):
        MIGRATIONS.up(c)


def test_lint_refuses_unsafe_migrations(tmp_path: Path) -> None:
    (tmp_path / "0001_x.sql").write_text("DROP TABLE solutions;")
    with pytest.raises(MigrationError, match="destructive"):
        Migrations("test", tmp_path, 1).load()


def test_network_settings_in_postgres(pg: tuple[PgStore, str]) -> None:
    from conftest import NETWORK

    from deformation.settings import Conflict as SettingsConflict
    from deformation.settings import PgSettings, seed

    s = PgSettings(pg[1])
    assert s.stamp() == "0" and seed(s, NETWORK) and not seed(s, NETWORK)
    cur = s.current()["volcano1"]
    assert cur.version == 1 and cur.updated_by == "seed"
    with pytest.raises(SettingsConflict):
        s.write([("volcano1", 0, cur.doc)], "x", "")
    s.write([("volcano1", 1, None)], "reviewer", "retired")
    assert s.current() == {} and [e.version for e in s.history("volcano1")] == [2, 1]
