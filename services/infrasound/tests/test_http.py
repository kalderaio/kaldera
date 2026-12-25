"""Every endpoint and rule through HTTP, as a viewer and a reviewer."""

from __future__ import annotations

import urllib.parse

from conftest import Served, camera_body
from synth import SID_T, SID_V, doc

V, R = "viewer@example.org", "reviewer@example.org"
Q = "from=2026-11-19T23:00:00Z&to=2026-11-20T01:00:00Z"
CAM = urllib.parse.quote(SID_V, safe="")


def test_health_and_authorization_fail_closed(served: Served) -> None:
    c = served.client
    assert c.call("GET", "/healthz", who=None) == (200, {"ok": True})
    assert c.call("GET", "/readyz", who=None)[0] == 200
    assert c.call("GET", "/v1/arrays", who=None)[0] == 401
    assert c.call("GET", "/v1/arrays", who="nobody@example.org") == (
        403,
        {"error": "not allowed: needs infrasound.arrays.read"},
    )
    assert c.call("PUT", f"/v1/cameras/{CAM}", who=V, body={})[0] == 403
    assert c.call("PUT", "/v1/settings/testvolcano", who=V, body={})[0] == 403
    served.iam.down = True
    try:
        assert c.call("GET", "/v1/arrays")[0] == 503
    finally:
        served.iam.down = False
    assert c.call("GET", "/v1/nothing")[0] == 404
    assert c.call("POST", "/v1/arrays")[0] == 405


def test_arrays_windows_and_detections(served: Served) -> None:
    c = served.client
    s, body = c.call("GET", "/v1/arrays")
    assert s == 200 and body["volcanoes"] == [
        {"id": "testvolcano", "display_name": "Test volcano", "vent": {"lon": 100.446, "lat": -7.541}}
    ]
    a = body["arrays"][0]
    assert a["name"] == "//infrasound.openkaldera.org/arrays/IS-A" and a["label"] == "South-west array"
    assert len(a["elements"]) == 5 and a["elements"][0]["sid"] == "XX.IS01..BDF" and 200 < a["aperture_m"] < 400
    assert 30 < a["vent"]["azimuth_deg"] < 60 and a["seismic"] == "XX.ST01..HHZ" and a["error"] == ""
    assert a["counts_24h"] == {"explosion": 1, "degassing": 1} and a["last_detection"]["kind"] == "degassing"
    assert a["processed_to"] and a["processing"]["window_s"] == 20
    assert c.call("GET", "/v1/arrays?volcano=nowhere")[1] == {"volcanoes": [], "arrays": []}
    s, w = c.call("GET", f"/v1/arrays/IS-A/windows?{Q}")
    assert s == 200 and len(w["t"]) == len(w["baz_deg"]) == len(w["correlation"]) > 100 and w["step_s"] == 5
    assert max(w["correlation"]) > 0.9
    assert c.call("GET", "/v1/arrays/nope/windows")[0] == 404
    assert c.call("GET", "/v1/arrays/IS-A/windows?from=2026-11-01T00:00:00Z&to=2026-11-20T00:00:00Z")[0] == 400
    assert c.call("GET", "/v1/arrays/IS-A/windows?from=x")[0] == 400
    s, d = c.call("GET", f"/v1/detections?{Q}")
    assert s == 200 and [x["kind"] for x in d["detections"]] == ["degassing", "explosion"]
    ex = d["detections"][1]
    assert ex["name"] == f"//infrasound.openkaldera.org/detections/{ex['id']}" and ex["reduced_pa"] > 5 and ex["asr"]
    assert c.call("GET", f"/v1/detections?{Q}&kind=explosion")[1]["detections"] == [ex]
    assert c.call("GET", f"/v1/detections?{Q}&kind=lava")[0] == 400
    assert c.call("GET", f"/v1/detections/{ex['id']}") == (200, ex)
    assert c.call("GET", "/v1/detections/nope")[0] == 404


def test_alarms(served: Served) -> None:
    s, body = served.client.call("GET", "/v1/alarms")
    assert s == 200 and len(body["alarms"]) == 1
    a = body["alarms"][0]
    assert a["id"] == "testvolcano.explosion" and a["level"] == "watch" and a["count"] == 1
    assert a["name"] == "//infrasound.openkaldera.org/alarms/testvolcano.explosion" and "array IS-A" in a["detail"]
    assert served.client.call("GET", "/v1/alarms?volcano=other")[1] == {"alarms": []}


def test_cameras_profiles_counts(served: Served) -> None:
    c = served.client
    s, body = c.call("GET", "/v1/cameras")
    assert s == 200 and [x["sid"] for x in body["cameras"]] == [SID_V]
    cam = body["cameras"][0]
    assert (
        cam["name"] == f"//infrasound.openkaldera.org/cameras/{SID_V}"
        and cam["version"] == 1
        and cam["sky"] == "bright"
    )
    assert cam["latest_profile"]["height_m"] > 0 and cam["processed_to"]
    assert [(x["sid"], x["configured"]) for x in body["streams"]] == [(SID_V, True), (SID_T, False)]
    s, p = c.call("GET", f"/v1/cameras/{CAM}/profiles?{Q}&points=2")
    assert s == 200 and len(p["profiles"]) == 6 and p["reference"] == p["profiles"][0]["time"]
    assert p["profiles"][0]["volume_change_m3"] == 0 and p["profiles"][-1]["volume_change_m3"] > 0
    assert "x_m" in p["profiles"][0] and "x_m" in p["profiles"][-1] and "x_m" not in p["profiles"][2]
    assert c.call("GET", f"/v1/cameras/{CAM}/profiles?points=lots")[0] == 400
    s, d = c.call("GET", f"/v1/cameras/{CAM}/detections?{Q}")
    assert s == 200 and [x["kind"] for x in d["detections"]] == ["rockfall", "rockfall"]
    s, k = c.call("GET", f"/v1/cameras/{CAM}/counts?{Q}")
    assert s == 200 and k["bin_s"] == 3600 and len(k["t"]) == 2 and k["seismic_type"] == "RF"
    assert sum(k["rockfall"]) == 2 and k["seismic"] == [1, 2] and sum(k["incandescence"]) == 0
    assert c.call("GET", "/v1/cameras/FDSN%3AXX_NO_CM_Y_I_V/profiles")[0] == 404


def test_camera_writes(served: Served) -> None:
    c = served.client
    sid = urllib.parse.quote(SID_T, safe="")
    body = {**camera_body(), "kind": "thermal", "version": 0}
    s, cam = c.call("PUT", f"/v1/cameras/{sid}", who=R, body=body)
    assert s == 201 and cam["version"] == 1 and cam["sky"] == "dark" and cam["updated_by"] == R
    assert c.call("PUT", f"/v1/cameras/{sid}", who=R, body=body)[0] == 409
    s, cam = c.call("PUT", f"/v1/cameras/{sid}", who=R, body={**body, "version": 1, "enabled": False})
    assert s == 200 and cam["version"] == 2 and cam["enabled"] is False
    assert c.call("PUT", f"/v1/cameras/{sid}", who=R, body={**body, "version": 2, "volcano": "elsewhere"})[0] == 400
    assert c.call("PUT", f"/v1/cameras/{sid}", who=R, body={**body, "version": 2, "kind": "x"})[0] == 400
    assert c.call("PUT", f"/v1/cameras/{sid}", who=R, body={**camera_body()})[0] == 400
    other = urllib.parse.quote("FDSN:XX_ST09_CM_Y_I_V", safe="")
    assert c.call("PUT", f"/v1/cameras/{other}", who=R, body={**body})[0] == 400
    assert c.call("DELETE", f"/v1/cameras/{sid}?version=1", who=R)[0] == 409
    assert c.call("DELETE", f"/v1/cameras/{sid}", who=R)[0] == 400
    assert c.call("DELETE", f"/v1/cameras/{sid}?version=2", who=R) == (204, None)
    assert c.call("DELETE", f"/v1/cameras/{sid}?version=2", who=R)[0] == 404


def test_settings(served: Served) -> None:
    c = served.client
    s, body = c.call("GET", "/v1/settings")
    assert s == 200 and [e["scope"] for e in body["scopes"]] == ["testvolcano"]
    v = body["scopes"][0]["version"]
    bad = doc(processing={"step_s": 60, "window_s": 30})
    assert c.call("PUT", "/v1/settings/testvolcano", who=R, body={"version": v, "doc": bad})[0] == 400
    assert c.call("PUT", "/v1/settings/testvolcano", who=R, body={"doc": doc()})[0] == 400
    assert c.call("PUT", "/v1/settings/other", who=R, body={"version": 0, "doc": doc()})[0] == 400
    s, e = c.call(
        "PUT",
        "/v1/settings/testvolcano",
        who=R,
        body={"version": v, "doc": doc(alarm={"window_min": 60}), "note": "longer"},
    )
    assert s == 200 and e["version"] == v + 1 and e["note"] == "longer" and e["updated_by"] == R
    assert c.call("PUT", "/v1/settings/testvolcano", who=R, body={"version": v, "doc": doc()})[0] == 409
    assert [x["version"] for x in c.call("GET", "/v1/settings/testvolcano/history")[1]["versions"]] == [v + 1, v]
    s, e = c.call("POST", "/v1/settings/testvolcano/rollback", who=R, body={"to": v, "version": v + 1})
    assert s == 200 and e["version"] == v + 2 and e["doc"]["alarm"]["window_min"] == 30
    ex = c.call("GET", "/v1/settings/export")[1]
    assert ex["kind"] == "infrasound.arrays" and "testvolcano" in ex["scopes"]
    ex["scopes"]["testvolcano"]["alarm"]["window_min"] = 45
    s, dry = c.call("POST", "/v1/settings/import?dry_run=true", who=R, body=ex)
    assert s == 200 and not dry["applied"] and dry["scopes"][0]["status"] == "changed"
    assert c.call("POST", "/v1/settings/import", who=R, body={"kind": "x"})[0] == 400
    assert c.call("GET", "/v1/settings/nowhere")[0] == 404
