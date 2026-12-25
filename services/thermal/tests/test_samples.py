"""The synthetic sample files the e2e script imports: they parse and match as the real ones would."""

from __future__ import annotations

from datetime import date, datetime, timezone

from thermal import firms, insar, samples
from thermal.objstore import MemoryObjects
from thermal.store import MemoryStore

LON, LAT = 100.4457, -7.5407


def test_firms_sample_is_near_the_position_but_one_row() -> None:
    p = firms.parse(samples.firms_csv(LON, LAT, datetime(2026, 11, 1, tzinfo=timezone.utc)))
    assert p.rejected == 0 and p.rows == len(p.records) > 10
    far = [r for r in p.records if abs(r["lat"] - LAT) > 0.1]
    assert len(far) == 1 and max(r["frp_mw"] or 0 for r in p.records) > 30


def test_insar_sample_is_a_rising_series() -> None:
    meta = {"volcano": "volcano1", "title": "", "kind": "displacement", "unit": "mm", "direction": "", "notes": ""}
    data = samples.insar_zip(LON, LAT, date(2026, 8, 1), epochs=4, n=40)
    ds, epochs = insar.import_files(MemoryStore(), MemoryObjects(), "insar.zip", data, meta, "test")
    assert len(epochs) == 4 and epochs[1].date == date(2026, 8, 13)
    assert ds.west < LON < ds.east and ds.south < LAT < ds.north
    assert (epochs[-1].max or 0) > 7 > (epochs[0].max or 0)
