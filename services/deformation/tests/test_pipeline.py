"""The daily jobs: simulated history, rapid then final, the PRIDE PPP-AR path with fakes, tilt and registry EDM."""

from __future__ import annotations

from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from conftest import NETWORK, local_network
from test_pride import hourly

from deformation.compute import Engine
from deformation.geodesy import geodetic_to_ecef
from deformation.network import Network, with_registry
from deformation.pipeline import Pipeline
from deformation.pride import PrideResult
from deformation.products import ProductSet
from deformation.store import MemoryStore

NOW = datetime(2026, 6, 1, 3, tzinfo=timezone.utc)


def sim_pipeline(now: datetime, store: MemoryStore | None = None) -> tuple[Pipeline, MemoryStore]:
    net = local_network()
    st = store or MemoryStore()
    return Pipeline(net, st, Engine(net, st, now=lambda: now.timestamp()), source="simulation", now=lambda: now), st


def test_simulation_is_deterministic_and_flagged() -> None:
    a, sa = sim_pipeline(NOW)
    b, sb = sim_pipeline(NOW)
    a.run_once()
    b.run_once()
    x, y = sa.solutions("ST01"), sb.solutions("ST01")
    assert len(x) == len(y) > 1000
    assert [(s.day, s.e, s.u) for s in x] == [(s.day, s.e, s.u) for s in y]
    assert {s.source for s in x} == {"simulation"} and {s.engine for s in x} == {"simulation"}
    assert sa.meta("simulation_anchor") == "2026-06-01"
    vid = a.net.volcano.id
    assert len(sa.events(vid)) == 7 and len([m for m in sa.models(vid) if m.preferred]) == 1
    assert all(e.id.endswith(f"-{vid}") and e.volcano == vid for e in sa.events(vid))


def test_rapid_days_are_reprocessed_with_final_products() -> None:
    p, st = sim_pipeline(NOW)
    p.run_once()
    rapid = [s.day for s in st.solutions("ST02") if s.product == "rapid"]
    assert rapid and max(rapid) == NOW.date() - timedelta(days=1) and len(rapid) <= 13
    later = NOW + timedelta(days=20)
    p2, _ = sim_pipeline(later, st)
    out = p2.run_once()
    assert out.reprocessed > 0
    by_day = {s.day: s for s in st.solutions("ST02")}
    assert all(by_day[d].product == "final" for d in rapid if d in by_day)


def test_a_rapid_solution_never_replaces_a_final_one() -> None:
    p, st = sim_pipeline(NOW)
    p.run_once()
    s = next(x for x in st.solutions("ST01") if x.product == "final")
    assert st.put_solution(replace(s, product="rapid", e=999.0)) is False
    assert next(x for x in st.solutions("ST01") if x.day == s.day).e == s.e


class FakePlatform:
    """The data API and the registry."""

    def __init__(self, files: dict[str, list[tuple[datetime, bytes]]]) -> None:
        self.files = files
        self.doc: dict[str, Any] = {"sites": [], "manual_observations": []}
        self.csv: dict[str, bytes] = {}

    def segments(self, sid: str, start: datetime, end: datetime) -> Any:
        return [
            {"start": t, "sha256": f"{sid}:{i}"} for i, (t, _) in enumerate(self.files.get(sid, [])) if start <= t < end
        ]

    def segment_content(self, sid: str, sha256: str) -> bytes:
        return self.files[sid][int(sha256.split(":")[-1])][1]

    def export_observations(self, station: str, channel: str, start: datetime, end: datetime) -> bytes:
        return self.csv.get(channel, b"")

    def network(self) -> dict[str, Any]:
        return self.doc


class FakeMirror:
    def __init__(self) -> None:
        self.has: set[date] = set()

    def get(self, day: date, tier: str) -> ProductSet | None:
        return self.best(day) if tier == "rapid" else None

    def best(self, day: date) -> ProductSet | None:
        if day not in self.has:
            return None
        return ProductSet(day, "rapid", "Wuhan University (WUM), local mirror", "rapid", "rapid", "rapid (OSB)", {})


class FakePride:
    """Returns the approximate position, moved east by 1 cm a day."""

    def __init__(self) -> None:
        self.calls: list[date] = []

    def solve(self, station: str, day: date, obs: bytes, products: ProductSet, approx_xyz: Any = None) -> PrideResult:
        self.calls.append(day)
        k = len(self.calls) - 1
        east = np.array([-np.sin(np.radians(100.4368)), np.cos(np.radians(100.4368)), 0.0])
        xyz = np.array(approx_xyz) + east * 0.01 * k
        return PrideResult(
            (float(xyz[0]), float(xyz[1]), float(xyz[2])),
            [[1e-6, 0, 0], [0, 1e-6, 0], [0, 0, 4e-6]],
            0.95,
            8.1,
            27,
            2880,
            "3.2.13",
        )


def pride_network() -> Network:
    net = local_network()
    return replace(
        net, stations=[replace(s, source="pride") for s in net.stations if s.code in ("ST01", "REF1")], tilt=[], edm=[]
    )


def test_pride_path_solves_days_and_backs_off_without_products() -> None:
    net = pride_network()
    st = MemoryStore()
    d1, d2, d3 = date(2026, 5, 28), date(2026, 5, 29), date(2026, 5, 30)
    files: dict[str, list[tuple[datetime, bytes]]] = {"FDSN:XX_ST01_GN_R_Y_X": []}
    for d in (d1, d2, d3):
        base = datetime(d.year, d.month, d.day, tzinfo=timezone.utc)
        for h in range(24):
            files["FDSN:XX_ST01_GN_R_Y_X"].append((base + timedelta(hours=h), hourly(h, start=base, count=120)))
    plat, mirror, pride = FakePlatform(files), FakeMirror(), FakePride()
    mirror.has = {d1, d2}
    now = datetime(2026, 5, 31, 1, tzinfo=timezone.utc)
    p = Pipeline(net, st, Engine(net, st), platform=plat, mirror=mirror, pride=pride, backfill_days=4, now=lambda: now)
    out = p.run_once()
    sols = st.solutions("ST01")
    assert [s.day for s in sols] == [d1, d2]
    assert sols[0].e == pytest.approx(0, abs=1e-6) and sols[1].e == pytest.approx(10.0, abs=0.01)
    assert sols[1].se == pytest.approx(1.0, abs=0.05) and sols[1].source == "pride" and sols[1].engine == "PRIDE PPP-AR"
    assert sols[1].products["source"].startswith("Wuhan") and st.reference("ST01") is not None
    job = st.job("ST01", d3)
    assert job is not None and job.attempts == 1 and "products" in job.last_error and job.next_try_at > now
    assert out.failed >= 1
    # REF1 has no RINEX stream: an error per day, retried later, never a crash.
    assert st.job("REF1", d1) is not None
    calls = len(pride.calls)
    p.run_once()
    assert len(pride.calls) == calls  # backing off


def test_demo_stub_rinex_gives_no_solution() -> None:
    net = pride_network()
    st = MemoryStore()
    d = date(2026, 5, 30)
    stub = (
        b"     3.04           OBSERVATION DATA    M                   RINEX VERSION / TYPE\n"
        + b" " * 60
        + b"END OF HEADER\n> simulated hour\n"
    )
    plat = FakePlatform({"FDSN:XX_ST01_GN_R_Y_X": [(datetime(2026, 5, 30, 1, tzinfo=timezone.utc), stub)]})
    mirror = FakeMirror()
    mirror.has = {d}
    p = Pipeline(
        net,
        st,
        Engine(net, st),
        platform=plat,
        mirror=mirror,
        pride=FakePride(),
        backfill_days=1,
        now=lambda: datetime(2026, 5, 31, 1, tzinfo=timezone.utc),
    )
    p.run_once()
    assert st.solutions("ST01") == []
    job = st.job("ST01", d)
    assert job is not None and "no usable RINEX" in job.last_error


def test_tilt_day_from_the_data_api() -> None:
    net = local_network()
    st = MemoryStore()
    plat = FakePlatform({})
    t0 = datetime(2026, 5, 30, tzinfo=timezone.utc)
    rows = ["time,station,channel,seq,value,unit,quality"]
    rows += [
        f'"{(t0 + timedelta(seconds=s)).isoformat().replace("+00:00", "Z")}","ST01","tilt-x",{s},'
        f'{2.0 + (s // 2) % 2},"urad",0'
        for s in range(0, 86400, 2)
    ]
    plat.csv["tilt-x"] = "\n".join(rows).encode()
    plat.csv["tilt-y"] = "\n".join(r.replace("tilt-x", "tilt-y") for r in rows).encode()
    plat.csv["tilt-temperature"] = b'time,value\n"2026-05-30T00:00:00Z",21.5\n'
    p = Pipeline(net, st, Engine(net, st), platform=plat)
    row = p.tilt_day(net.tilt[0], t0.date(), "dataapi")
    assert row is not None and row.x == pytest.approx(2.5) and row.temperature == 21.5 and row.samples == 43200
    plat.csv["tilt-x"] = "\n".join(rows[:100]).encode()
    assert p.tilt_day(net.tilt[0], t0.date(), "dataapi") is None  # a partial day is biased


def test_registry_edm_readings_are_ingested_once_and_stay_deleted() -> None:
    net = local_network()
    st = MemoryStore()
    plat = FakePlatform({})
    plat.doc["manual_observations"] = [
        {
            "id": "mo-1",
            "site_id": "site-rf1",
            "observed_from_site_id": "site-pos-charlie",
            "parameter": "EDM slope distance",
            "value": 4567.123,
            "unit": "m",
            "observed_at": "2026-05-30T02:00:00Z",
            "recorder": "observer@example.org",
        },
        {
            "id": "mo-2",
            "site_id": "site-rf1",
            "observed_from_site_id": "site-pos-charlie",
            "parameter": "temperature",
            "value": 21,
            "unit": "Cel",
            "observed_at": "2026-05-30T02:00:00Z",
        },
    ]
    p = Pipeline(net, st, Engine(net, st), platform=plat)
    assert p.ingest_registry() == 1
    assert p.ingest_registry() == 0
    m = st.measurements("cha-rf1")
    assert (
        [x.id for x in m] == ["reg-mo-1"] and m[0].recorded_by == "observer@example.org" and m[0].source == "registry"
    )
    assert st.delete_measurement("cha-rf1", "reg-mo-1", "analyst@example.org")
    assert p.ingest_registry() == 0 and st.measurements("cha-rf1") == []


def test_registry_positions_override_the_file() -> None:
    net = local_network()
    doc = {
        "volcanoes": [
            {"id": "volcano1", "placement": {"kind": "geo", "lon": 100.45, "lat": -7.54, "elevation_m": 2911}}
        ],
        "sites": [
            {"id": "site-st01", "placement": {"kind": "geo", "lon": 100.437, "lat": -7.546, "elevation_m": 2400}}
        ],
    }
    moved = with_registry(net, doc)
    s1 = moved.station("ST01")
    assert s1 is not None and (s1.lon, s1.height_m) == (100.437, 2400.0)
    assert moved.volcano.elevation_m == 2911 and moved.station("REF1") == net.station("REF1")


def test_network_file_is_valid() -> None:
    net = local_network()
    assert net.reference == "REF1" and len(net.stations) == 7 and len(net.edm) == 4
    assert geodetic_to_ecef(net.volcano.lon, net.volcano.lat, 0).shape == (3,)
    assert Path(NETWORK).exists()


def test_mirror_sync_keeps_archive_paths_and_skips_unpublished_finals(tmp_path: Path) -> None:
    from deformation.mirror import sync
    from deformation.products import ProductMirror, mirror_layout

    asked: list[str] = []

    def fetch(url: str) -> bytes:
        asked.append(url)
        if "bdspride" in url and "wcc/" in url and "2026150" in url:
            raise OSError("not yet")
        return b"data"

    out = sync(tmp_path, date(2026, 6, 1), 15, "ftp://rapid", "ftps://bdspride", "https://antex", fetch=fetch)
    assert out["fetched"] > 0 and (tmp_path / "antex" / "igs20.atx").exists()
    day = date(2026, 5, 31)
    for rel in mirror_layout(day)["rapid"].values():
        assert (tmp_path / rel).exists(), rel
    assert not any("wcc/" in u and "2026151" in u for u in asked)  # final products of yesterday: not asked
    again = sync(tmp_path, date(2026, 6, 1), 15, "ftp://rapid", "ftps://bdspride", "https://antex", fetch=fetch)
    assert again["present"] >= out["fetched"] - 3
    assert ProductMirror(f"file://{tmp_path}", tmp_path / "cache").get(day, "rapid") is not None
