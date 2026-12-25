from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest

from forecast.inputs import PlatformInputs

T0 = datetime(2026, 3, 1, tzinfo=timezone.utc)


def fake(urls: list[str]) -> Any:
    def get(url: str) -> Any:
        urls.append(url)
        u = urlparse(url)
        q = parse_qs(u.query)
        if u.path == "/v1/seismicity":
            return {
                "bins": ["2026-03-01T00:00:00Z", "2026-03-01T01:00:00Z"],
                "counts": {"VA": [2, 3], "VB": [1, 0]},
                "total": {"counts": [4, 5]},
            }
        if u.path == "/v1/series":
            return {"points": [{"t": q["start"][0], "v": 250.0}, {"t": q["end"][0], "min": 100.0, "max": 300.0}]}
        if u.path == "/v1/tilt/stations":
            return {"stations": [{"station": "TLT2"}, {"station": "TLT1"}]}
        if u.path == "/v1/tilt/series":
            return {
                "t": ["2026-03-01T00:00:00Z", "2026-03-02T00:00:00Z", "2026-03-04T00:00:00Z"],
                "radial": [1.0, 3.0, 5.0],
            }
        raise OSError("404")

    return get


def test_event_counts_by_type_and_total() -> None:
    urls: list[str] = []
    p = PlatformInputs(fake(urls), "http://events", "http://fdsnws", "http://deformation")
    s = p.fetch("v1", {"kind": "event_rate"}, T0, T0 + timedelta(hours=2))
    assert s.v == [4.0, 5.0] and s.bin_s == 3600
    s = p.fetch("v1", {"kind": "event_rate", "types": ["VA", "VB"]}, T0, T0 + timedelta(hours=2))
    assert s.v == [3.0, 3.0]
    assert "type=VA" in urls[-1]


def test_derived_streams_and_dr_scale() -> None:
    urls: list[str] = []
    p = PlatformInputs(fake(urls), "http://events", "http://fdsnws", "http://deformation")
    s = p.fetch("v1", {"kind": "dr", "station": "XX.ST01"}, T0, T0 + timedelta(days=45))
    assert "sid=FDSN%3AXX_ST01_DR_U_X_S" in urls[0]
    assert len(urls) == 2  # read in 30-day chunks
    assert s.v[:2] == [2.5, 2.0] and s.unit == "cm²"
    s = p.fetch("v1", {"kind": "rsam", "station": "XX.ST01"}, T0, T0 + timedelta(days=1))
    assert "XX_ST01_RS_U_X_Z" in urls[-1] and s.v[0] == 250.0


def test_tilt_rate_defaults_to_the_first_station() -> None:
    urls: list[str] = []
    p = PlatformInputs(fake(urls), "http://events", "http://fdsnws", "http://deformation")
    s = p.fetch("v1", {"kind": "tilt_rate"}, T0, T0 + timedelta(days=4))
    assert urls[0].endswith("/v1/tilt/stations?volcano=v1")
    assert "station=TLT1" in urls[-1] and "volcano=v1" in urls[-1]
    assert s.v == [2.0, 1.0] and s.t[0] == T0 + timedelta(hours=12)
    with pytest.raises(ValueError):
        p.fetch("v1", {"kind": "nope"}, T0, T0 + timedelta(days=1))
