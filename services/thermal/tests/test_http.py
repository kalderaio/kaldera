"""Every endpoint and rule through HTTP: cameras and ROIs, the collector, alarms, hotspot and InSAR imports."""

from __future__ import annotations

import io
import zipfile
from datetime import datetime, timedelta
from urllib.parse import quote

from conftest import Served
from synth import DOME, MODIS_CSV, T0, THERMAL, VIIRS_CSV
from test_insar import tif

from thermal import alarms

V, A, R = "viewer@example.org", "analyst@example.org", "reviewer@example.org"
CAM = quote(THERMAL, safe="")


def Z(t: datetime) -> str:  # noqa: N802
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def test_health_and_authorization_fail_closed(served: Served) -> None:
    c = served.client
    assert c.call("GET", "/healthz", who=None) == (200, {"ok": True})
    assert c.call("GET", "/v1/cameras", who=None)[0] == 401
    assert c.call("GET", "/v1/cameras", who="nobody@example.org") == (
        403,
        {"error": "not allowed: needs thermal.data.read"},
    )
    assert c.call("PUT", f"/v1/cameras/{CAM}/settings", who=V, body={"version": 0, "doc": {}})[0] == 403
    assert c.call("PUT", "/v1/volcanoes/testvolcano/settings", who=A, body={"version": 0, "doc": {}})[0] == 403
    assert c.call("POST", "/v1/hotspots/import", who=V, raw=b"x")[0] == 403
    served.iam.down = True
    try:
        assert c.call("GET", "/v1/cameras")[0] == 503
    finally:
        served.iam.down = False
    assert c.call("GET", "/v1/nothing")[0] == 404
    assert c.call("DELETE", "/v1/cameras")[0] == 405


def test_cameras_rois_collector_and_alarms(served: Served) -> None:
    c = served.client
    s, cams = c.call("GET", "/v1/cameras")
    assert s == 200 and [x["sid"] for x in cams["cameras"]] == [THERMAL]
    cam = cams["cameras"][0]
    assert cam["volcano_id"] == "testvolcano" and cam["settings_version"] == 0 and cam["rois"][0]["id"] == "frame"
    assert c.call("GET", "/v1/cameras/FDSN%3AXX_ST01_CM_Y_I_V")[0] == 404

    doc = {
        "label": "Crater",
        "rois": [{"id": "dome", "label": "Dome", "kind": "dome", "polygon": DOME, "threshold_c": 300}],
    }
    s, out = c.call("PUT", f"/v1/cameras/{CAM}/settings", who=A, body={"version": 0, "doc": doc, "note": "dome"})
    assert s == 200 and out["version"] == 1 and out["updated_by"] == A and out["changes"][0]["path"] == "$"
    assert c.call("PUT", f"/v1/cameras/{CAM}/settings", who=A, body={"version": 0, "doc": doc})[0] == 409
    assert (
        c.call("PUT", f"/v1/cameras/{CAM}/settings", who=A, body={"version": 1, "doc": {"rois": [{"id": "x"}]}})[0]
        == 400
    )
    s, st = c.call("GET", f"/v1/cameras/{CAM}/settings")
    assert st["version"] == 1 and st["effective"]["palette"] == "ironbow"
    assert len(c.call("GET", f"/v1/cameras/{CAM}/settings/history")[1]["versions"]) == 1

    s, vs = c.call(
        "PUT", "/v1/volcanoes/testvolcano/settings", who=R, body={"version": 0, "doc": {"cameras": {"min_baseline": 6}}}
    )
    assert s == 200 and vs["version"] == 1
    assert c.call("GET", "/v1/volcanoes/nowhere/settings")[0] == 404

    done = served.collector.run_once()
    assert done == {THERMAL: 40} and served.collector.run_once() == {THERMAL: 0}

    s, ser = c.call("GET", f"/v1/cameras/{CAM}/series?from={Z(T0)}&to={Z(T0 + timedelta(hours=8))}")
    assert s == 200 and [x["roi"] for x in ser["series"]] == ["frame", "dome"]
    dome = ser["series"][1]
    assert dome["count"] == 40 and dome["anomalies"] >= 1 and dome["threshold_c"] == 300
    hot = dome["samples"][-1]
    assert abs(hot["p95_c"] - 320) < 8 and hot["anomalous"] and hot["baseline_c"] < 170
    assert dome["samples"][10]["anomalous"] is False
    assert c.call("GET", f"/v1/cameras/{CAM}/series?roi=nope")[0] == 404
    assert c.call("GET", f"/v1/cameras/{CAM}/series?from=yesterday")[0] == 400
    frames = c.call("GET", f"/v1/cameras/{CAM}/frames?from={Z(T0)}")[1]["frames"]
    assert len(frames) == 40 and frames[0]["status"] == "ok" and frames[0]["source"] == "palette"

    s, ov = c.call("GET", "/v1/overview?volcano=testvolcano")
    roi = ov["cameras"][0]["rois"][1]
    assert roi["id"] == "dome" and roi["latest"]["anomalous"] and len(roi["spark"]) == 40
    assert c.call("GET", "/v1/overview?volcano=nowhere")[0] == 404

    served.now[0] = T0 + timedelta(hours=6, minutes=40)
    s, al = c.call("GET", "/v1/alarms")
    kinds = {a["kind"]: a for a in al["alarms"]}
    assert kinds["roi_threshold"]["level"] == "warning" and kinds["roi_threshold"]["camera"] == THERMAL
    assert (
        kinds["roi_threshold"]["name"]
        == "//thermal.openkaldera.org/alarms/testvolcano.FDSN:XX_ST01_CM_Y_I_T.dome.threshold"
    )
    alarms.record(served.store, served.world, served.now[0])
    assert c.call("GET", "/v1/alarms")[1]["history"][0]["ended_at"] is None
    served.now[0] = T0 + timedelta(hours=12)
    assert c.call("GET", "/v1/alarms")[1]["alarms"] == []
    alarms.record(served.store, served.world, served.now[0])
    assert c.call("GET", "/v1/alarms")[1]["history"][0]["ended_at"] is not None
    served.now[0] = T0 + timedelta(hours=8)


def test_hotspot_import_vrp_and_alarm(served: Served) -> None:
    c = served.client
    s, dry = c.call("POST", "/v1/hotspots/import?filename=modis.csv&dry_run=true", who=A, raw=MODIS_CSV.encode())
    assert s == 200 and dry["dry_run"] and dry["matched"] == 2 and dry["inserted"] == 0
    s, imp = c.call("POST", "/v1/hotspots/import?filename=modis.csv", who=A, raw=MODIS_CSV.encode())
    assert s == 201 and imp["rows"] == 4 and imp["inserted"] == 2 and imp["by_volcano"] == {"testvolcano": 2}
    again = c.call("POST", "/v1/hotspots/import?filename=modis.csv", who=A, raw=MODIS_CSV.encode())[1]
    assert again["inserted"] == 0 and again["duplicates"] == 2
    viirs = c.call("POST", "/v1/hotspots/import?filename=viirs.csv", who=A, raw=VIIRS_CSV.encode())[1]
    assert viirs["inserted"] == 2 and viirs["rejected"] == 1
    assert c.call("POST", "/v1/hotspots/import", who=A, raw=b"a,b\n1,2\n")[0] == 400
    assert c.call("POST", "/v1/hotspots/import", who=A, raw=b"\xff\xfe")[0] == 400
    imports = c.call("GET", "/v1/hotspots/imports")[1]
    assert len(imports["imports"]) == 3 and imports["fetcher"] == {"enabled": False, "last": None}

    q = "volcano=testvolcano&from=2026-10-30T00:00:00Z&to=2026-11-05T00:00:00Z"
    s, hs = c.call("GET", f"/v1/hotspots?{q}")
    assert s == 200 and len(hs["hotspots"]) == 4 and hs["volcano"]["radius_km"] == 10
    s, vrp = c.call("GET", f"/v1/hotspots/vrp?{q}")
    assert [p["vrp_mw"] for p in vrp["overpasses"]] == [35.5, 72.5] and len(vrp["daily"]) == 6

    served.now[0] = T0 + timedelta(days=1, hours=20)
    try:
        hot = next(a for a in c.call("GET", "/v1/alarms?volcano=testvolcano")[1]["alarms"] if a["kind"] == "hotspot")
        assert (
            hot["level"] == "warning"
            and hot["value"] == 72.5
            and "2 satellite hotspots in 1 overpasses" in hot["detail"]
        )
        assert c.call("GET", "/v1/overview")[0] == 400
        ov = c.call("GET", "/v1/overview?volcano=testvolcano")[1]
        assert ov["hotspots"]["count_24h"] == 2 and ov["hotspots"]["peak_vrp_7d_mw"] == 72.5
    finally:
        served.now[0] = T0 + timedelta(hours=8)


def test_insar_import_grid_profile_point_delete(served: Served) -> None:
    c = served.client
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("20240101.geo.tif", tif(0.0))
        z.writestr("20240113.geo.tif", tif(20.0))
    q = "volcano=testvolcano&title=Sentinel-1%20desc&kind=displacement&unit=mm&direction=descending"
    q += "&heading_deg=-169&incidence_deg=39"
    s, ds = c.call("POST", f"/v1/insar/import?{q}&filename=ts.zip", who=A, raw=buf.getvalue())
    assert s == 201 and ds["title"] == "Sentinel-1 desc" and len(ds["epochs"]) == 2 and ds["incidence_deg"] == 39
    assert ds["name"] == f"//thermal.openkaldera.org/insar/{ds['id']}"
    assert c.call("POST", f"/v1/insar/import?{q}", who=A, raw=b"junk")[0] == 400
    assert c.call("POST", "/v1/insar/import?volcano=testvolcano&kind=sky", who=A, raw=tif(1))[0] == 400
    assert c.call("POST", "/v1/insar/import?volcano=testvolcano", who=V, raw=tif(1))[0] == 403
    s, lst = c.call("GET", "/v1/insar/datasets?volcano=testvolcano")
    assert [d["id"] for d in lst["datasets"]] == [ds["id"]]
    s, g = c.call("GET", f"/v1/insar/datasets/{ds['id']}/epochs/1/grid")
    assert s == 200 and g["width"] == 100 and len(g["values"]) == 10_000 and g["values"][0] is None
    assert c.call("GET", f"/v1/insar/datasets/{ds['id']}/epochs/9/grid")[0] == 404
    s, p = c.call("GET", f"/v1/insar/datasets/{ds['id']}/profile?from=99.951,-7.0&to=100.049,-7.0&n=21")
    assert s == 200 and p["dates"] == ["2024-01-01", "2024-01-13"] and p["values"][1][10] > 15
    assert c.call("GET", f"/v1/insar/datasets/{ds['id']}/profile?from=a&to=b")[0] == 400
    s, pt = c.call("GET", f"/v1/insar/datasets/{ds['id']}/point?lon=100.0&lat=-7.0")
    assert pt["inside"] and [round(x["value"]) for x in pt["points"]] == [0, 20]
    assert c.call("GET", f"/v1/insar/datasets/{ds['id']}/point?lon=100&lat=0")[1]["points"] == []
    assert c.call("DELETE", f"/v1/insar/datasets/{ds['id']}", who=A)[0] == 204
    assert c.call("GET", f"/v1/insar/datasets/{ds['id']}")[0] == 404 and served.objects.data == {}


def test_volcanoes(served: Served) -> None:
    s, out = served.client.call("GET", "/v1/volcanoes")
    assert s == 200 and [v["id"] for v in out["volcanoes"]] == ["testvolcano"]
    assert out["volcanoes"][0]["cameras"] == 1 and out["volcanoes"][0]["tuning"]["radius_km"] == 10
