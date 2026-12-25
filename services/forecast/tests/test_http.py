"""The HTTP API: permissions, validation, failure forecasts stored and read, dv/v and correlations served."""

from __future__ import annotations

from datetime import timedelta

import numpy as np
from conftest import NOW, TF, Served

from forecast.dvv import encode
from forecast.inputs import ts
from forecast.store import CcfDay, DvvRow

BODY = {
    "volcano": "testvolcano",
    "input": {"kind": "event_rate", "types": ["VTA"]},
    "start": (NOW - timedelta(days=8)).isoformat(),
    "end": NOW.isoformat(),
    "bin_h": 4,
    "methods": ["linear", "mle"],
    "p": 1.0,
}


def test_permissions(served: Served) -> None:
    c = served.client
    assert c.call("GET", "/v1/volcanoes", who=None)[0] == 401
    assert c.call("GET", "/v1/volcanoes", who="nobody@example.org")[0] == 403
    assert c.call("POST", "/v1/ffm/fits", body={**BODY, "label": "x"})[0] == 403
    assert c.call("POST", "/v1/dvv/recompute", body={"volcano": "testvolcano"})[0] == 403
    assert c.call("GET", "/v1/nothing")[0] == 404
    assert c.call("DELETE", "/v1/volcanoes")[0] == 405


def test_preview_and_fit_round_trip(served: Served) -> None:
    c = served.client
    st, out = c.call("POST", "/v1/ffm/preview", body=BODY)
    assert st == 200, out
    res = out["result"]
    assert res["label"].startswith("Decision support")
    assert len(res["bins"]["t"]) == 48
    lin, mle = res["fits"]["linear"], res["fits"]["mle"]
    assert lin["ok"] and mle["ok"], (lin, mle)
    for f in (lin, mle):
        assert abs((ts(f["tf"]) - TF).total_seconds()) < 12 * 3600
    assert res["curves"]["linear"]["inverse"][0] > res["curves"]["linear"]["inverse"][-1]
    assert len(res["skill"]["mle"]["hindcasts"]) == 8

    st, made = c.call(
        "POST", "/v1/ffm/fits", who="reviewer@example.org", body={**BODY, "label": "VT swarm", "note": "n"}
    )
    assert st == 201, made
    assert made["name"] == "//forecast.openkaldera.org/fits/" + made["id"]
    assert made["created_by"] == "reviewer@example.org"
    st, lst = c.call("GET", "/v1/ffm/fits?volcano=testvolcano")
    assert st == 200 and [f["id"] for f in lst["fits"]] == [made["id"]]
    assert "bins" not in lst["fits"][0]["result"]
    assert c.call("GET", f"/v1/ffm/fits/{made['id']}")[1]["result"]["bins"]["t"]
    assert c.call("DELETE", f"/v1/ffm/fits/{made['id']}", who="reviewer@example.org")[0] == 204
    assert c.call("GET", f"/v1/ffm/fits/{made['id']}")[0] == 404


def test_validation(served: Served) -> None:
    c = served.client
    bad = [
        ({**BODY, "volcano": "nowhere"}, 404),
        ({**BODY, "input": {"kind": "rsam"}}, 400),
        ({**BODY, "input": {"kind": "event_rate", "station": "XX.A"}}, 400),
        ({**BODY, "methods": ["magic"]}, 400),
        ({**BODY, "p": 7}, 400),
        ({**BODY, "bin_h": 0.25, "start": (NOW - timedelta(days=300)).isoformat()}, 400),
        ({**BODY, "end": (NOW + timedelta(days=2)).isoformat()}, 400),
        ({**BODY, "fit_start": (NOW + timedelta(days=1)).isoformat()}, 400),
    ]
    for body, want in bad:
        st, out = c.call("POST", "/v1/ffm/preview", body=body)
        assert st == want, (body, out)
    st, out = c.call("POST", "/v1/ffm/preview", body={**BODY, "input": {"kind": "rsam", "station": "XX.DOWN"}})
    assert st == 502 and "could not be read" in out["error"]
    st, out = c.call("POST", "/v1/ffm/fits", who="reviewer@example.org", body=BODY)
    assert st == 400 and "label" in out["error"]


def test_dvv_series_ccf_and_recompute(served: Served) -> None:
    c, store = served.client, served.store
    d0 = NOW.date() - timedelta(days=5)
    for i in range(4):
        d = d0 + timedelta(days=i)
        store.put_ccf("testvolcano", "XX.A-XX.B", d, "x", CcfDay(d, 48, encode(np.array([0.0, 1.0, 0.5]))))
    store.replace_dvv(
        "testvolcano",
        "XX.A-XX.B",
        [DvvRow("XX.A-XX.B", d0 + timedelta(days=i), -0.01 * i, 0.9, 0.002) for i in range(4)],
    )
    store.replace_dvv(
        "testvolcano", "XX.A", [DvvRow("XX.A", d0 + timedelta(days=i), 0.0, 0.8, 0.004) for i in range(4)]
    )
    st, out = c.call("GET", "/v1/dvv/series?volcano=testvolcano")
    assert st == 200
    assert len(out["t"]) == 4 and len(out["pairs"]) == 2
    assert out["dvv"][3] < 0 and out["dvv"][3] > -0.03
    st, one = c.call("GET", "/v1/dvv/series?volcano=testvolcano&pair=XX.A-XX.B")
    assert one["dvv"] == [0.0, -0.01, -0.02, -0.03]
    assert c.call("GET", "/v1/dvv/series?volcano=testvolcano&pair=XX.Z")[0] == 404
    st, pairs = c.call("GET", "/v1/dvv/pairs?volcano=testvolcano")
    assert [p["kind"] for p in pairs["pairs"]] == ["cross", "auto"]
    assert c.call("GET", "/v1/dvv/ccf?volcano=testvolcano")[0] == 400
    st, ccf = c.call("GET", "/v1/dvv/ccf?volcano=testvolcano&pair=XX.A")
    assert st == 200 and ccf["days"] == [] and len(ccf["lags_s"]) <= 601
    st, req = c.call(
        "POST", "/v1/dvv/recompute", who="reviewer@example.org", body={"volcano": "testvolcano", "from": "2026-11-10"}
    )
    assert st == 202 and req["from"] == "2026-11-10"
    pending = store.recompute("testvolcano")
    assert pending is not None and pending.requested_by == "reviewer@example.org"
    assert (
        c.call(
            "POST",
            "/v1/dvv/recompute",
            who="reviewer@example.org",
            body={"volcano": "testvolcano", "from": "2027-01-01"},
        )[0]
        == 400
    )


def test_volcanoes_and_inputs(served: Served) -> None:
    st, out = served.client.call("GET", "/v1/volcanoes")
    assert st == 200
    v = {x["id"]: x for x in out["volcanoes"]}
    assert v["testvolcano"]["display_name"] == "Test volcano"
    assert v["testvolcano"]["noise"]["sample_rate_hz"] == 10.0
    assert [p["pair"] for p in v["testvolcano"]["pairs"]] == ["XX.A-XX.B", "XX.A"]
    kinds = served.client.call("GET", "/v1/inputs")[1]["kinds"]
    assert {k["kind"] for k in kinds} == {"event_rate", "rsam", "dr", "tilt_rate"}
