"""FIRMS CSV parsing, matching to volcanoes, and VRP."""

from __future__ import annotations

from datetime import datetime, timezone

from synth import MODIS_CSV, VIIRS_CSV

from thermal import firms
from thermal.cameras import Volcano, haversine_km
from thermal.hotspots import Fetcher, bbox
from thermal.settings import volcano_tuning

VOLS = {"testvolcano": Volcano("testvolcano", "Test volcano", 100.0, -7.0), "far": Volcano("far", "Far", 101.5, -8.5)}


def test_parse_modis_and_viirs() -> None:
    m = firms.parse(MODIS_CSV)
    assert m.rows == 4 and m.rejected == 0 and len(m.records) == 4
    r = m.records[0]
    assert r["source"] == "MODIS" and r["satellite"] == "Aqua" and r["frp_mw"] == 25.5 and r["confidence"] == "high"
    assert r["at"] == datetime(2026, 11, 1, 2, 15, tzinfo=timezone.utc) and r["daynight"] == "D"
    assert [x["confidence"] for x in m.records] == ["high", "nominal", "low", "high"]
    v = firms.parse(VIIRS_CSV)
    assert v.rows == 3 and v.rejected == 1 and v.errors[0].startswith("line 4")
    assert v.records[0]["source"] == "VIIRS" and v.records[0]["satellite"] == "Suomi NPP"
    assert v.records[0]["brightness_k"] == 367.0 and v.records[1]["confidence"] == "nominal"
    bad = firms.parse("a,b\n1,2\n")
    assert bad.rows == 0 and "missing columns" in bad.errors[0]
    no_zero = firms.parse("latitude,longitude,acq_date,acq_time,frp\n-7,110,2026-11-01,45,1\n")
    assert no_zero.records[0]["at"] == datetime(2026, 11, 1, 0, 45, tzinfo=timezone.utc)


def test_match_radius_and_confidence() -> None:
    recs = firms.parse(MODIS_CSV).records
    out = firms.match(recs, VOLS, {"far": volcano_tuning("far", {"hotspots": {"radius_km": 5}})}, "imp-1")
    assert [h.volcano for h in out] == ["testvolcano", "testvolcano", "far"]
    assert out[0].distance_km < 1 and out[0].id == firms.hotspot_id(recs[0])
    strict = firms.match(
        recs, VOLS, {"testvolcano": volcano_tuning("testvolcano", {"hotspots": {"min_confidence": "high"}})}, "i"
    )
    assert [h.frp_mw for h in strict if h.volcano == "testvolcano"] == [25.5]
    loose = firms.match(
        recs, VOLS, {"testvolcano": volcano_tuning("testvolcano", {"hotspots": {"min_confidence": "low"}})}, "i"
    )
    assert sum(1 for h in loose if h.volcano == "testvolcano") == 3


def test_overpasses_daily_vrp_and_energy() -> None:
    recs = firms.parse(MODIS_CSV).records + firms.parse(VIIRS_CSV).records
    hs = [h for h in firms.match(recs, VOLS, {}, "i") if h.volcano == "testvolcano"]
    passes = firms.overpasses(hs)
    assert [(p["satellite"], p["pixels"], p["vrp_mw"]) for p in passes] == [("Aqua", 2, 35.5), ("Suomi NPP", 2, 72.5)]
    days = firms.daily(passes, datetime(2026, 11, 1, tzinfo=timezone.utc), datetime(2026, 11, 4, tzinfo=timezone.utc))
    assert [d["vrp_max_mw"] for d in days] == [35.5, 72.5, None]
    assert days[0]["energy_j"] == 0 and days[1]["energy_j"] == (35.5 + 72.5) / 2 * 1e6 * 86400
    assert days[2]["energy_j"] > days[1]["energy_j"]


def test_fetcher_url_and_box_keep_the_key_in_the_path() -> None:
    w, s, e, n = bbox(100.0, -7.0, 11.132)
    assert round(n - s, 3) == 0.2 and round(e - w, 3) > 0.2
    f = Fetcher(store=None, world=None, key="KEY123", sources=("VIIRS_SNPP_NRT",))  # type: ignore[arg-type]
    assert f.url("VIIRS_SNPP_NRT", (1, 2, 3, 4)).endswith("/KEY123/VIIRS_SNPP_NRT/1.0000,2.0000,3.0000,4.0000/2")
    assert round(haversine_km(110, -7, 110, -7.1), 2) == 11.12
