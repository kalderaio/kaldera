"""ObsPy reads a running platform's FDSN station and event services.

    EXCHANGE_FDSN_URL=http://localhost:5173/api/fdsnws EXCHANGE_TOKEN=... \
    EXCHANGE_STATION_TOKEN=... EXCHANGE_START=2026-11-01T00:00:00 EXCHANGE_END=2026-12-01T00:00:00 \
        pytest scripts/test/conformance/test_exchange_obspy.py

The event service gets EXCHANGE_TOKEN; the station service gets EXCHANGE_STATION_TOKEN (default EXCHANGE_TOKEN).
Skips without ObsPy or without the environment; scripts/e2e/exchange.sh sets it.
"""

import os

import pytest

obspy = pytest.importorskip("obspy")
from obspy.clients.fdsn import Client  # noqa: E402
from obspy.clients.fdsn.header import FDSNNoDataException  # noqa: E402

BASE = os.environ.get("EXCHANGE_FDSN_URL", "")
TOKEN = os.environ.get("EXCHANGE_TOKEN", "")
if not BASE or not TOKEN:
    pytest.skip("EXCHANGE_FDSN_URL and EXCHANGE_TOKEN not set", allow_module_level=True)

START = obspy.UTCDateTime(os.environ["EXCHANGE_START"])
END = obspy.UTCDateTime(os.environ["EXCHANGE_END"])


def client(service, token):
    c = Client(BASE, _discover_services=False, service_mappings={service: f"{BASE}/fdsnws/{service}/1"})
    c.request_headers["Authorization"] = "Bearer " + token
    return c


def test_get_events():
    cat = client("event", TOKEN).get_events(starttime=START, endtime=END, includearrivals=True,
                                            includeallorigins=True, includeallmagnitudes=True)
    assert len(cat) > 0
    for ev in cat:
        assert str(ev.resource_id).startswith("smi:")
        assert ev.event_type is not None
        assert ev.creation_info.agency_id
        if ev.origins:
            o = ev.preferred_origin()
            assert o is not None and -90 <= o.latitude <= 90
            picks = {str(p.resource_id) for p in ev.picks}
            assert all(str(a.pick_id) in picks for a in o.arrivals)
        if ev.magnitudes:
            assert ev.preferred_magnitude() is not None


def test_get_events_filters():
    c = client("event", TOKEN)
    everything = c.get_events(starttime=START, endtime=END)
    newest = c.get_events(starttime=START, endtime=END, limit=1)
    assert len(newest) == 1 and newest[0].resource_id == everything[0].resource_id
    with pytest.raises(FDSNNoDataException):
        c.get_events(starttime=obspy.UTCDateTime(2001, 1, 1), endtime=obspy.UTCDateTime(2001, 1, 2))


def test_read_inventory():
    token = os.environ.get("EXCHANGE_STATION_TOKEN", TOKEN)
    inv = client("station", token).get_stations(level="response")
    assert len(inv) > 0
    channels = [cha for net in inv for sta in net for cha in sta]
    assert channels
    with_response = [cha for cha in channels if cha.response and cha.response.response_stages]
    assert with_response
    for cha in with_response:
        assert cha.response.instrument_sensitivity is not None
