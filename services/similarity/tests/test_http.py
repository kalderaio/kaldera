"""Every endpoint and rule through HTTP, as a viewer and a reviewer."""

from __future__ import annotations

from conftest import Served

V, R = "viewer@example.org", "reviewer@example.org"
Q = "volcano=testvolcano&start=2026-10-31T00:00:00Z&end=2026-11-02T00:00:00Z"


def test_health_and_authorization_fail_closed(served: Served) -> None:
    c = served.client
    assert c.call("GET", "/healthz", who=None) == (200, {"ok": True})
    assert c.call("GET", "/v1/families", who=None)[0] == 401
    assert c.call("GET", "/v1/families", who="nobody@example.org") == (
        403,
        {"error": "not allowed: needs similarity.families.read"},
    )
    assert c.call("POST", "/v1/templates", who=V, body={})[0] == 403
    assert c.call("POST", "/v1/recluster", who=V, body={})[0] == 403
    served.iam.down = True
    try:
        assert c.call("GET", "/v1/families")[0] == 503
    finally:
        served.iam.down = False
    assert c.call("GET", "/v1/nothing")[0] == 404
    assert c.call("PUT", "/v1/families")[0] == 405


def test_volcanoes_summary_and_families(served: Served) -> None:
    c = served.client
    s, body = c.call("GET", "/v1/volcanoes")
    assert s == 200 and [v["id"] for v in body["volcanoes"]] == ["other", "testvolcano"]
    assert body["volcanoes"][1]["display_name"] == "Test volcano" and body["volcanoes"][1]["families"] == 3
    s, summ = c.call("GET", "/v1/summary?volcano=testvolcano")
    assert s == 200 and summ["families"] == 3 and summ["in_families"] == 24
    assert c.call("GET", "/v1/summary?volcano=nowhere")[0] == 404
    s, fams = c.call("GET", f"/v1/families?{Q}")
    assert s == 200 and len(fams["families"]) == 3 and fams["unclustered"] == 12
    f = fams["families"][0]
    assert f["name"] == f"//similarity.openkaldera.org/families/{f['id']}" and f["size"] == 8 and len(f["members"]) == 8
    assert f["mean_cc"] > 0.95 and f["rate"]["recent"] == 8 and f["rate"]["firing"]
    assert c.call("GET", "/v1/families?volcano=testvolcano&start=x")[0] == 400


def test_family_detail_waveforms_matrix_rate(served: Served) -> None:
    c = served.client
    fid = c.call("GET", f"/v1/families?{Q}")[1]["families"][0]["id"]
    s, f = c.call("GET", f"/v1/families/{fid}")
    assert s == 200 and len(f["members"]) == 8 and all(m["cc_to_master"] > 0.9 for m in f["members"])
    s, w = c.call("GET", f"/v1/families/{fid}/waveforms")
    assert s == 200 and w["master"] == f["master"] and len(w["stations"]) == 4
    st = w["stations"][0]
    assert len(st["members"]) == 8 and len(st["stack"]) == 450 and max(map(abs, st["stack"])) == 1.0
    s, m = c.call("GET", f"/v1/families/{fid}/matrix")
    assert s == 200 and len(m["matrix"]) == 8 and m["matrix"][0][0] == 1.0 and m["threshold"] == 0.8
    s, r = c.call("GET", f"/v1/families/{fid}/rate?bin=hour")
    assert s == 200 and sum(r["counts"]) == 8 and r["bin_s"] == 3600 and len(r["points"]) == 8
    assert c.call("GET", f"/v1/families/{fid}/rate?bin=year")[0] == 400
    assert c.call("GET", "/v1/families/nope")[0] == 404
    s, e = c.call("GET", f"/v1/events/{f['master']}")
    assert s == 200 and e["family"] == fid and len(e["similar"]) >= 7


def test_label_and_recluster(served: Served) -> None:
    c = served.client
    fid = c.call("GET", f"/v1/families?{Q}")[1]["families"][0]["id"]
    s, f = c.call("PATCH", f"/v1/families/{fid}", who=R, body={"label": "North flank VT", "note": "steady since Nov"})
    assert s == 200 and f["label"] == "North flank VT" and f["updated_by"] == R
    assert c.call("PATCH", f"/v1/families/{fid}", who=R, body={"colour": "red"})[0] == 400
    assert c.call("PATCH", f"/v1/families/{fid}", who=R, body={"label": "x" * 81})[0] == 400
    s, out = c.call("POST", "/v1/recluster", who=R, body={"volcano": "testvolcano"})
    assert s == 200 and out["families"] == 3
    assert c.call("GET", f"/v1/families/{fid}")[1]["label"] == "North flank VT"


def test_templates_runs_and_detections(served: Served) -> None:
    c = served.client
    fams = c.call("GET", f"/v1/families?{Q}")[1]["families"]
    fid = fams[0]["id"]
    assert c.call("POST", "/v1/templates", who=R, body={"volcano": "testvolcano"})[0] == 400
    s, t = c.call("POST", "/v1/templates", who=R, body={"family_id": fid, "name": "F stack"})
    assert s == 201 and t["source"] == "family" and t["active"] and len(t["channels"]) == 4
    s, full = c.call("GET", f"/v1/templates/{t['id']}")
    assert s == 200 and len(full["channels"][0]["samples"]) == 450
    s, t2 = c.call("POST", "/v1/templates", who=R, body={"event_id": fams[1]["master"]})
    assert s == 201 and t2["source"] == "event"
    assert c.call("POST", "/v1/templates", who=R, body={"event_id": "unknown"})[0] == 404
    s, p = c.call("PATCH", f"/v1/templates/{t2['id']}", who=R, body={"active": False, "name": "one event"})
    assert s == 200 and not p["active"] and p["label"] == "one event"
    assert len(c.call("GET", "/v1/templates?volcano=testvolcano")[1]["templates"]) == 2
    start, end = "2026-11-01T00:00:00Z", "2026-11-01T03:00:00Z"
    assert c.call("POST", "/v1/runs", who=R, body={"templates": [t["id"]], "start": end, "end": start})[0] == 400
    assert (
        c.call("POST", "/v1/runs", who=R, body={"templates": [t["id"]], "start": "2026-01-01T00:00:00Z", "end": end})[0]
        == 400
    )
    assert c.call("POST", "/v1/runs", who=R, body={"templates": [], "start": start, "end": end})[0] == 400
    s, run = c.call("POST", "/v1/runs", who=R, body={"templates": [t["id"]], "start": start, "end": end, "post": False})
    assert s == 202 and run["status"] == "queued" and run["name"].endswith(run["id"])
    assert c.call("GET", "/v1/runs?volcano=testvolcano")[1]["runs"][0]["id"] == run["id"]
    s, cancelled = c.call("POST", f"/v1/runs/{run['id']}/cancel", who=R)
    assert s == 200 and cancelled["status"] == "cancelled"
    assert c.call("POST", f"/v1/runs/{run['id']}/cancel", who=R)[0] == 409
    s, got = c.call("GET", f"/v1/runs/{run['id']}")
    assert s == 200 and got["detections"] == []
    s, tr = c.call("GET", f"/v1/runs/{run['id']}/trace")
    assert s == 200 and tr["cc"] == []
    assert c.call("GET", "/v1/detections?volcano=testvolcano")[1] == {"detections": []}
    assert c.call("DELETE", f"/v1/templates/{t2['id']}", who=R)[0] == 204
    assert c.call("GET", f"/v1/templates/{t2['id']}")[0] == 404


def test_alarms(served: Served) -> None:
    # Three families of eight events appear within six hours of now, against no rate before: each one alarms.
    s, body = served.client.call("GET", "/v1/alarms?volcano=testvolcano")
    assert s == 200 and len(body["alarms"]) == 3 and body["history"] == []
    a = body["alarms"][0]
    assert a["kind"] == "rate_jump" and a["value"] == 8 and a["baseline"] == 0 and a["threshold"] == 5
    assert a["id"] == f"testvolcano.{a['family_id']}" and a["name"].endswith(a["id"])
    assert served.client.call("GET", "/v1/alarms?volcano=other")[1]["alarms"] == []
