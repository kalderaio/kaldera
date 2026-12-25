"""Every endpoint of the spec and every rule, through HTTP, as a viewer, an analyst and a reviewer."""

from __future__ import annotations

from typing import Any

import pytest
from conftest import Served

A, V, R = "analyst@example.org", "viewer@example.org", "reviewer@example.org"
WIN = "from=2026-02-01T00:00:00Z&to=2026-06-01T00:00:00Z"


def test_health_and_readiness(served: Served) -> None:
    c = served.client
    assert c.call("GET", "/healthz", who=None) == (200, {"ok": True})
    status, body = c.call("GET", "/readyz", who=None)
    assert status == 200 and body["checks"] == {"database": "ok", "iam": "ok"}


def test_authentication_and_authorization_fail_closed(served: Served) -> None:
    c = served.client
    assert c.call("GET", "/v1/stations", who=None)[0] == 401
    assert c.call("GET", "/v1/stations", who="stranger@example.org") == (401, {"error": "invalid or expired token"})
    assert c.call("GET", "/v1/stations", who="nobody@example.org") == (
        403,
        {"error": "not allowed: needs deformation.solutions.read"},
    )
    assert c.call("POST", "/v1/events", who=V, body={})[0] == 403
    assert c.call("POST", "/v1/models/x/prefer", who=A)[0] == 403
    served.iam.down = True
    try:
        assert c.call("GET", "/v1/stations") == (503, {"error": "authorization unavailable"})
        assert c.call("GET", "/readyz", who=None)[0] == 503
    finally:
        served.iam.down = False
    assert c.call("GET", "/v1/nothing")[0] == 404
    assert c.call("PUT", "/v1/stations")[0] == 405


def test_stations(served: Served) -> None:
    status, body = served.client.call("GET", "/v1/stations")
    assert status == 200
    assert body["volcano"]["id"] == "volcano1"
    st = {s["code"]: s for s in body["stations"]}
    assert st["ST01"]["name"] == "//deformation.openkaldera.org/stations/ST01"
    assert st["REF1"]["role"] == "reference"
    assert st["ST06"]["state"] == "late" and st["ST01"]["state"] == "reporting"


def test_solutions_and_their_rules(served: Served) -> None:
    c = served.client
    status, s = c.call("GET", f"/v1/solutions?station=ST03&{WIN}")
    assert status == 200
    n = len(s["t"])
    assert n > 100
    for k in ("e", "n", "u", "se", "sn", "su", "fitted_e", "fitted_n", "fitted_u", "outlier", "product", "fix_rate"):
        assert len(s[k]) == n, k
    assert s["reference"] == "REF1" and s["sampling"] == "daily" and s["removed"] == []
    assert s["processing"]["simulated"] is True and s["processing"]["mode"] == "static"
    assert set(s["product"]) <= {"rapid", "final"} and s["product"][-1] == "rapid" and s["product"][0] == "final"
    first = next(i for i, o in enumerate(s["outlier"]) if not o)
    assert s["e"][first] == 0 and s["n"][first] == 0
    assert c.call("GET", "/v1/solutions")[0] == 400
    assert c.call("GET", "/v1/solutions?station=XX99") == (404, {"error": "no station XX99"})
    assert c.call("GET", "/v1/solutions?station=ST01&reference=NOPE")[0] == 400
    assert c.call("GET", "/v1/solutions?station=ST01&from=yesterday")[1] == {
        "error": "from and to must be RFC 3339 dates"
    }
    assert c.call("GET", "/v1/solutions?station=ST01&from=2026-05-01T00:00:00Z&to=2026-04-01T00:00:00Z")[1] == {
        "error": "from must be before to"
    }
    assert c.call("GET", "/v1/solutions?station=ST01&from=2020-01-01T00:00:00Z&to=2026-01-01T00:00:00Z")[0] == 400
    assert c.call("GET", "/v1/solutions?station=ST01&remove=trend,wobble")[1] == {
        "error": "remove takes trend, seasonal and steps, not wobble"
    }
    status, flat = c.call("GET", f"/v1/solutions?station=ST01&{WIN}&remove=steps,trend")
    assert status == 200 and flat["removed"] == ["trend", "steps"]
    status, g = c.call("GET", f"/v1/solutions?station=ST01&{WIN}&reference=IGS20")
    assert status == 200 and g["reference"] == "IGS20"


def test_a_step_event_reaches_every_fit_at_once(served: Served) -> None:
    c = served.client
    before = c.call("GET", f"/v1/solutions?station=ST02&{WIN}")[1]
    status, ev = c.call(
        "POST",
        "/v1/events",
        who=A,
        body={
            "kind": "antenna_change",
            "at": "2026-04-10T03:00:00Z",
            "title": "Radome",
            "stations": ["ST02"],
            "step": True,
        },
    )
    assert status == 201 and ev["created_by"] == A and ev["name"] == f"//deformation.openkaldera.org/events/{ev['id']}"
    after = c.call("GET", f"/v1/solutions?station=ST02&{WIN}")[1]
    assert ev["id"] in [x["event_id"] for x in after["steps"]]
    assert ev["id"] not in [x["event_id"] for x in before["steps"]]
    v = c.call("GET", f"/v1/velocities?{WIN}")[1]
    assert ev["id"] in [x["event_id"] for x in next(y for y in v["velocities"] if y["station"] == "ST02")["steps"]]
    assert c.call("DELETE", f"/v1/events/{ev['id']}", who=A) == (204, None)
    again = c.call("GET", f"/v1/solutions?station=ST02&{WIN}")[1]
    assert ev["id"] not in [x["event_id"] for x in again["steps"]]
    assert (A, "", "event.create") in [(a, v, b) for a, v, b, *_ in served.store.audit_log]


def test_a_delegated_change_records_the_acting_service(served: Served) -> None:
    c = served.client
    body = {"kind": "other", "at": "2026-04-11T03:00:00Z", "title": "Assistant note"}
    status, ev = c.call("POST", "/v1/events", who=A, via="service:assistant", body=body)
    assert status == 201 and ev["created_by"] == A
    assert c.call("DELETE", f"/v1/events/{ev['id']}", who=A, via="service:assistant") == (204, None)
    rows = [(a, v, b) for a, v, b, *_ in served.store.audit_log]
    assert (A, "service:assistant", "event.create") in rows
    assert (A, "service:assistant", "event.delete") in rows


def test_velocities(served: Served) -> None:
    c = served.client
    status, v = c.call("GET", f"/v1/velocities?{WIN}")
    assert status == 200 and v["reference"] == "REF1" and v["seasonal"] is False
    assert {"station": "REF1", "reason": "reference_station"} in v["skipped"]
    st1 = next(x for x in v["velocities"] if x["station"] == "ST01")
    assert st1["n_epochs"] >= 18 and 0 < st1["coverage"] <= 1 and st1["se"] > 0
    assert c.call("GET", "/v1/velocities?from=2026-05-10T00:00:00Z&to=2026-06-01T00:00:00Z")[1] == {
        "error": "a velocity needs a window of at least 30 days"
    }
    assert c.call("GET", f"/v1/velocities?{WIN}&seasonal=maybe")[0] == 400
    status, g = c.call("GET", f"/v1/velocities?{WIN}&reference=IGS20&seasonal=true")
    assert status == 200 and g["seasonal"] is True and len(g["velocities"]) == 7


def test_baselines(served: Served) -> None:
    c = served.client
    status, b = c.call("GET", f"/v1/baselines?{WIN}")
    assert status == 200 and len(b["baselines"]) == 21
    one = next(x for x in b["baselines"] if x["id"] == "ST01-ST03")
    assert one["name"] == "//deformation.openkaldera.org/baselines/ST01-ST03" and one["length_m"] > 1000
    status, s = c.call("GET", f"/v1/baselines/ST01-ST03/series?{WIN}")
    assert status == 200 and s["dl"][0] == 0 and len(s["t"]) == len(s["dl"]) == len(s["sdl"])
    assert c.call("GET", "/v1/baselines/ST03-ST01/series")[0] == 404
    assert c.call("GET", "/v1/baselines/ST01-XX/series")[0] == 404
    assert c.call("GET", "/v1/baselines/ST01-ST03/series?from=x")[0] == 400


def test_tilt(served: Served) -> None:
    c = served.client
    status, t = c.call("GET", "/v1/tilt/stations")
    assert status == 200
    st1 = next(x for x in t["stations"] if x["station"] == "ST01")
    assert st1["live"] == {"x": "tilt-x", "y": "tilt-y"}
    assert st1["temperature_coefficient"] == pytest.approx(0.32, abs=0.03)
    status, s = c.call("GET", f"/v1/tilt/series?station=ST01&{WIN}")
    assert status == 200 and len(s["t"]) == len(s["radial"]) == len(s["temperature"]) > 50
    assert s["radial_rate"] > 0  # inflating
    assert c.call("GET", "/v1/tilt/series?station=ST02")[0] == 404
    assert c.call("GET", "/v1/tilt/series")[0] == 400


def _record(c: Any, line: str, **kw: Any) -> tuple[int, Any]:
    return c.call("POST", f"/v1/edm/lines/{line}/measurements", who=A, body=kw)  # type: ignore[no-any-return]


def test_edm_lines_and_measurements(served: Served) -> None:
    c = served.client
    status, lines = c.call("GET", f"/v1/edm/lines?{WIN}")
    assert status == 200 and {x["id"] for x in lines["lines"]} == {"cha-rf1", "ech-rf2", "alp-rf3", "bra-rf4"}
    kal = next(x for x in lines["lines"] if x["id"] == "cha-rf1")
    assert kal["measurements"] >= 3 and kal["rate_mm_per_day"] is not None and kal["name"].endswith("edmLines/cha-rf1")
    status, ms = c.call("GET", f"/v1/edm/lines/cha-rf1/measurements?{WIN}")
    assert status == 200 and ms["line_id"] == "cha-rf1"
    last = ms["measurements"][-1]["distance_m"]
    assert c.call("GET", "/v1/edm/lines/nope/measurements")[0] == 404
    assert _record(c, "cha-rf1", measured_at="2026-05-31T03:00:00Z")[1] == {
        "error": "distance_m must be a positive number of metres"
    }
    assert _record(c, "cha-rf1", distance_m=last)[1] == {"error": "measured_at must be an RFC 3339 time"}
    assert _record(c, "cha-rf1", measured_at="2026-06-03T00:00:00Z", distance_m=last)[1] == {
        "error": "measured_at cannot be in the future"
    }
    assert _record(c, "cha-rf1", measured_at="2026-05-31T03:00:00Z", distance_m=last, sigma_mm=99)[0] == 400
    assert _record(c, "cha-rf1", measured_at="2026-05-31T03:00:00Z", distance_m=last, pressure_hpa=100)[0] == 400
    status, err = _record(c, "cha-rf1", measured_at="2026-05-31T03:00:00Z", distance_m=last + 0.6)
    assert status == 422 and "more than 0.5 m" in err["error"]
    status, m = _record(c, "cha-rf1", measured_at="2026-05-31T03:00:20Z", distance_m=last - 0.004, notes="clear sky")
    assert status == 201 and m["recorded_by"] == A and m["campaign"] == "2026-05" and m["sigma_mm"] == 3
    assert m["name"] == f"//deformation.openkaldera.org/edmLines/cha-rf1/measurements/{m['id']}"
    assert _record(c, "cha-rf1", measured_at="2026-05-31T03:00:50Z", distance_m=last)[1] == {
        "error": "the line already has a measurement at that minute"
    }
    assert _record(c, "nope", measured_at="2026-05-31T03:00:00Z", distance_m=1.0)[0] == 404
    assert c.call("DELETE", f"/v1/edm/lines/cha-rf1/measurements/{m['id']}", who=V)[0] == 403
    assert c.call("DELETE", f"/v1/edm/lines/cha-rf1/measurements/{m['id']}", who=A) == (204, None)
    assert c.call("DELETE", f"/v1/edm/lines/cha-rf1/measurements/{m['id']}", who=A)[0] == 404


def test_events_crud_and_rules(served: Served) -> None:
    c = served.client
    status, evs = c.call("GET", "/v1/events")
    assert status == 200 and len(evs["events"]) == 7
    ats = [e["at"] for e in evs["events"]]
    assert ats == sorted(ats)
    st4 = c.call("GET", "/v1/events?station=ST04")[1]["events"]
    assert all(not e["stations"] or "ST04" in e["stations"] for e in st4) and len(st4) == 4
    win = c.call("GET", "/v1/events?from=2026-03-01T00:00:00Z&to=2026-06-01T00:00:00Z")[1]["events"]
    assert all(e["at"] >= "2026-03" for e in win)
    assert c.call("POST", "/v1/events", who=A, body={"kind": "other", "at": "2026-05-01T00:00:00Z"})[1] == {
        "error": "title is required, at most 120 characters"
    }
    assert (
        c.call("POST", "/v1/events", who=A, body={"kind": "volcano", "at": "2026-05-01T00:00:00Z", "title": "x"})[0]
        == 400
    )
    assert c.call("POST", "/v1/events", who=A, body={"kind": "other", "at": "2026-07-01T00:00:00Z", "title": "x"})[
        1
    ] == {"error": "at cannot be in the future"}
    bad = c.call(
        "POST",
        "/v1/events",
        who=A,
        body={"kind": "other", "at": "2026-05-01T00:00:00Z", "title": "x", "stations": ["ZZ"]},
    )
    assert bad == (400, {"error": "unknown stations: ZZ"})
    quake = next(e for e in evs["events"] if e["id"].startswith("ev-quake-regional-"))
    status, clash = c.call(
        "POST",
        "/v1/events",
        who=A,
        body={
            "kind": "maintenance",
            "at": quake["at"][:10] + "T20:00:00Z",
            "title": "Mast",
            "stations": ["ST05"],
            "step": True,
        },
    )
    assert status == 409 and "already places an offset" in clash["error"]
    status, ev = c.call(
        "POST", "/v1/events", who=A, body={"kind": "maintenance", "at": "2026-05-20T08:00:00Z", "title": "Visit"}
    )
    assert status == 201 and ev["step"] is False and ev["stations"] == [] and ev["notes"] == ""
    status, ev2 = c.call(
        "PATCH", f"/v1/events/{ev['id']}", who=A, body={"notes": "Cleaned the panels", "stations": ["ST01"]}
    )
    assert (
        status == 200
        and ev2["notes"] == "Cleaned the panels"
        and ev2["title"] == "Visit"
        and ev2["stations"] == ["ST01"]
    )
    assert c.call("PATCH", f"/v1/events/{ev['id']}", who=A, body={"step": "yes"})[0] == 400
    assert c.call("PATCH", "/v1/events/nope", who=A, body={})[0] == 404
    assert c.call("PATCH", f"/v1/events/{ev['id']}", who=V, body={})[0] == 403
    assert c.call("DELETE", f"/v1/events/{ev['id']}", who=A) == (204, None)
    assert c.call("DELETE", f"/v1/events/{ev['id']}", who=A)[0] == 404


def test_models(served: Served) -> None:
    c = served.client
    status, ms = c.call("GET", "/v1/models")
    assert status == 200
    preferred = [m for m in ms["models"] if m["preferred"]]
    assert len(preferred) == 1 and preferred[0]["title"] == "Summit source, last 90 days"
    p = preferred[0]
    assert p["name"] == f"//deformation.openkaldera.org/models/{p['id']}" and p["kind"] == "mogi"
    assert len(p["observed"]) == len(p["predicted"]) == len(p["residuals"]) >= 3
    body = {
        "from": "2026-03-01T00:00:00Z",
        "to": "2026-06-01T00:00:00Z",
        "title": "Check",
        "depth_min_km": 1,
        "depth_max_km": 6,
    }
    status, run = c.call("POST", "/v1/models", who=A, body=body)
    assert (
        status == 201 and run["created_by"] == A and run["preferred"] is False and 1 <= run["source"]["depth_km"] <= 6
    )
    assert run["source"]["dv_m3_per_yr"] > 0 and run["fit"]["variance_reduction"] > 0.5
    assert c.call("POST", "/v1/models", who=A, body={**body, "depth_min_km": 5, "depth_max_km": 5.2})[1] == {
        "error": "depth bounds must lie within 0.2–20 km and span at least 0.5 km"
    }
    assert c.call("POST", "/v1/models", who=A, body={**body, "from": "2026-05-20T00:00:00Z"})[0] == 400
    assert c.call("POST", "/v1/models", who=A, body={**body, "stations": ["ST01", "ST02"]})[1] == {
        "error": "a Mogi fit needs velocities at three stations or more in the window"
    }
    assert c.call("POST", "/v1/models", who=A, body={**body, "stations": ["ZZ"]})[0] == 400
    status, got = c.call("GET", f"/v1/models/{run['id']}")
    assert status == 200 and got["source"] == run["source"]
    assert c.call("GET", "/v1/models/nope")[0] == 404
    status, patched = c.call("PATCH", f"/v1/models/{run['id']}", who=A, body={"title": "Checked", "notes": "ok"})
    assert status == 200 and patched["title"] == "Checked" and patched["source"] == run["source"]
    assert c.call("PATCH", f"/v1/models/{run['id']}", who=A, body={"title": " "})[0] == 400
    assert c.call("DELETE", f"/v1/models/{p['id']}", who=A)[1] == {
        "error": "the preferred model cannot be deleted: prefer another run first"
    }
    status, pref = c.call("POST", f"/v1/models/{run['id']}/prefer", who=R)
    assert status == 200 and pref["preferred"] is True
    ms = c.call("GET", "/v1/models")[1]["models"]
    assert [m["id"] for m in ms if m["preferred"]] == [run["id"]]
    assert ms[0]["created_at"] >= ms[-1]["created_at"]
    assert c.call("DELETE", f"/v1/models/{p['id']}", who=A) == (204, None)
    assert c.call("POST", "/v1/models/nope/prefer", who=R)[0] == 404


def test_summary(served: Served) -> None:
    c = served.client
    status, s = c.call("GET", f"/v1/summary?{WIN}")
    assert status == 200 and s["state"] == "inflating" and s["reference"] == "REF1"
    assert s["stations"] == {"total": 7, "reporting": 6, "late": 1, "stopped": 0}
    assert s["uplift"]["station"] and s["extension"]["baseline"] and s["tilt"]["station"] == "ST01" and s["edm"]
    kinds = [x["kind"] for x in s["changes"]]
    assert "station_late" in kinds and "event" in kinds
    assert c.call("GET", "/v1/summary?from=2026-05-10T00:00:00Z&to=2026-06-01T00:00:00Z")[1] == {
        "error": "the summary needs a window of at least 30 days"
    }
    deflating = c.call("GET", "/v1/summary?from=2023-10-01T00:00:00Z&to=2024-06-01T00:00:00Z")[1]
    assert deflating["state"] == "deflating", deflating


def test_invalid_json_body(served: Served) -> None:
    import urllib.request

    from conftest import token

    req = urllib.request.Request(served.client.base + "/v1/events", data=b"{nope", method="POST")
    req.add_header("Authorization", f"Bearer {token(A)}")
    try:
        urllib.request.urlopen(req)
    except urllib.error.HTTPError as e:
        assert e.code == 400


def test_long_series_are_compressed(served: Served) -> None:
    import gzip
    import json
    import urllib.request

    from conftest import token

    req = urllib.request.Request(served.client.base + f"/v1/solutions?station=ST01&{WIN}")
    req.add_header("Authorization", f"Bearer {token(V)}")
    req.add_header("Accept-Encoding", "gzip")
    with urllib.request.urlopen(req) as r:
        assert r.headers["Content-Encoding"] == "gzip"
        assert json.loads(gzip.decompress(r.read()))["station"] == "ST01"
