"""Every endpoint and rule through HTTP, as a viewer and a reviewer."""

from __future__ import annotations

from conftest import Served

V, R = "viewer@example.org", "reviewer@example.org"
Q = "volcano=testvolcano&start=2026-11-01T00:00:00Z&end=2026-11-01T01:00:00Z"


def test_health_and_authorization_fail_closed(served: Served) -> None:
    c = served.client
    assert c.call("GET", "/healthz", who=None) == (200, {"ok": True})
    assert c.call("GET", "/version", who=None) == (200, {"release": "0.0.0-dev", "commit": "", "inputs": ""})
    assert c.call("GET", "/v1/locations", who=None)[0] == 401
    assert c.call("GET", "/v1/locations", who="nobody@example.org") == (
        403,
        {"error": "not allowed: needs asl.sources.read"},
    )
    assert c.call("POST", "/v1/calibrations", who=V, body={})[0] == 403
    served.iam.down = True
    try:
        assert c.call("GET", "/v1/locations")[0] == 503
    finally:
        served.iam.down = False
    assert c.call("GET", "/v1/nothing")[0] == 404
    assert c.call("PUT", "/v1/locations")[0] == 405


def test_volcanoes_grid_and_summary(served: Served) -> None:
    c = served.client
    s, body = c.call("GET", "/v1/volcanoes")
    assert s == 200 and [v["id"] for v in body["volcanoes"]] == ["other", "testvolcano"]
    tv = body["volcanoes"][1]
    assert tv["display_name"] == "Test volcano" and tv["active"] and tv["settings"]["grid"]["side"] == 101
    assert tv["last_location"] == "2026-11-01T00:59:00Z" and not body["volcanoes"][0]["active"]
    s, g = c.call("GET", "/v1/volcanoes/testvolcano/grid")
    assert s == 200 and g["side"] == 101 and g["terrain"] == "cone" and len(g["stations"]) == 7
    assert g["stations"][0]["site_factor"] == 1.6 and g["model"]["spreading"] == 0.5
    assert c.call("GET", "/v1/volcanoes/other/grid")[0] == 422
    assert c.call("GET", "/v1/volcanoes/nowhere/grid")[0] == 404
    s, summ = c.call("GET", "/v1/summary")
    assert s == 200 and summ["latest"]["time"] == "2026-11-01T00:59:00Z" and summ["hour"]["windows"] == 60
    assert len(summ["dr"]) == 7 and summ["alarms"][0]["kind"] == "dr_high"


def test_track_surface_and_dr(served: Served) -> None:
    c = served.client
    s, body = c.call("GET", f"/v1/locations?{Q}")
    assert s == 200 and body["total"] == 60 and len(body["locations"]) == 60
    loc = body["locations"][0]
    assert {"lat", "lon", "misfit", "semi_major_m", "azimuth_deg", "a0"} <= set(loc) and "amplitudes" not in loc
    assert c.call("GET", f"/v1/locations?{Q}&amplitudes=true")[1]["locations"][0]["amplitudes"]["XX.S00"] > 0
    assert c.call("GET", f"/v1/locations?{Q}&max_misfit=-1")[1]["total"] == 0
    assert c.call("GET", f"/v1/locations?{Q}&max_misfit=x")[0] == 400
    assert (
        c.call("GET", "/v1/locations?volcano=testvolcano&start=2026-11-02T00:00:00Z&end=2026-11-01T00:00:00Z")[0] == 400
    )
    assert (
        c.call("GET", "/v1/locations?volcano=testvolcano&start=2026-01-01T00:00:00Z&end=2026-11-01T00:00:00Z")[0] == 400
    )
    s, sf = c.call("GET", "/v1/surface?volcano=testvolcano&time=2026-11-01T00:30:00Z")
    assert s == 200 and len(sf["misfit"]) == 101 * 101 and sf["time"] == "2026-11-01T00:30:00Z"
    assert sf["misfit"][sf["best"]] == min(x for x in sf["misfit"] if x is not None)
    assert c.call("GET", "/v1/surface?volcano=testvolcano&time=2026-10-01T00:00:00Z")[0] == 404
    s, dr = c.call("GET", f"/v1/dr?{Q}")
    assert s == 200 and len(dr["stations"]) == 7 and len(dr["network"]["t"]) == 60 and dr["wave"] == "surface"
    assert dr["stations"][0]["located_share"] == 1.0
    assert len(c.call("GET", f"/v1/dr?{Q}&station=XX.S01")[1]["stations"]) == 1
    s, al = c.call("GET", "/v1/alarms")
    assert s == 200 and al["alarms"][0]["id"] == "testvolcano.dr_high"
    assert c.call("GET", "/v1/alarms?volcano=nowhere")[0] == 404


def test_calibration_flow(served: Served) -> None:
    c = served.client
    assert c.call("POST", "/v1/calibrations", who=R, body={"volcano": "testvolcano", "events": ["a"]})[0] == 400
    assert (
        c.call("POST", "/v1/calibrations", who=R, body={"volcano": "testvolcano", "events": ["a", "b"], "colour": 1})[0]
        == 400
    )
    assert (
        c.call(
            "POST", "/v1/calibrations", who=R, body={"volcano": "testvolcano", "events": ["a", "b"], "lapse_factor": 1}
        )[0]
        == 400
    )
    assert c.call("POST", "/v1/calibrations", who=R, body={"volcano": "other", "events": ["a", "b"]})[0] == 422
    s, cal = c.call("POST", "/v1/calibrations", who=R, body={"volcano": "testvolcano", "events": ["a", "b", "a"]})
    assert s == 202 and cal["status"] == "queued" and cal["events"] == 2 and cal["previous"]["XX.S00"] == 1.6
    assert cal["created_by"] == R and cal["name"].endswith(cal["id"])
    assert c.call("POST", f"/v1/calibrations/{cal['id']}/review", who=R, body={"decision": "accepted"})[0] == 409
    stored = served.store.calibration(cal["id"])
    assert stored is not None
    stored.status, stored.factors = "done", {"XX.S00": {"factor": 1.4, "scatter_log10": 0.02, "events": 2}}
    served.store.put_calibration(stored)
    assert c.call("POST", f"/v1/calibrations/{cal['id']}/review", who=V, body={"decision": "accepted"})[0] == 403
    assert c.call("POST", f"/v1/calibrations/{cal['id']}/review", who=R, body={"decision": "maybe"})[0] == 400
    s, rev = c.call("POST", f"/v1/calibrations/{cal['id']}/review", who=R, body={"decision": "accepted", "note": "ok"})
    assert s == 200 and rev["review"] == "accepted" and rev["reviewed_by"] == R
    assert c.call("POST", f"/v1/calibrations/{cal['id']}/review", who=R, body={"decision": "rejected"})[0] == 409
    s, lst = c.call("GET", "/v1/calibrations?volcano=testvolcano")
    assert s == 200 and lst["calibrations"][0]["id"] == cal["id"] and "per_event" not in lst["calibrations"][0]
    assert c.call("GET", f"/v1/calibrations/{cal['id']}")[1]["event_ids"] == ["a", "b"]
    assert c.call("GET", "/v1/calibrations/nope")[0] == 404
    assert ("reviewer@example.org", "calibration.accepted") in [(a[0], a[1]) for a in served.store.audits]
