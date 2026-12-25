"""POST /v1/measure: the measures of a selected window, validation, authorization and the contract. No platform."""

from __future__ import annotations

import base64
import json
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import yaml
from kaldera import NoDataError, PlatformError
from kaldera.service.authz import Authorizer
from obspy import Stream
from test_classifier import SIDS, T0, FakeClient, volcano

import classifier
from classifier.features import measure as event_measure
from classifier.server import ROUTES, serve

ROOT = Path(__file__).resolve().parents[3]
PEOPLE = {"viewer@example.org": ["classifier.measures.read"], "nobody@example.org": []}
MISSING = "FDSN:XX_ST09_00_H_H_Z"
FORBIDDEN = "FDSN:XX_ST08_00_H_H_Z"


def token(sub: str) -> str:
    body = base64.urlsafe_b64encode(json.dumps({"sub": sub, "kind": "user"}).encode()).decode().rstrip("=")
    return f"{body}.signature"


def iam(url: str, tok: str) -> tuple[int, bytes]:
    sub = json.loads(base64.urlsafe_b64decode(tok.split(".")[0] + "==")).get("sub") if "." in tok else None
    if sub not in PEOPLE:
        return 401, b'{"error":"invalid or expired token"}'
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
    res = [
        {"resource": r, "permission": p, "allowed": p in PEOPLE[sub]} for r in q["resource"] for p in q["permission"]
    ]
    return 200, json.dumps({"results": res}).encode()


class Waves(FakeClient):
    """The synthetic traces; one channel has no data and one the caller may not read."""

    def __init__(self, kind: str, empty: bool = False) -> None:
        super().__init__(kind)
        self.empty = empty

    def get_waveforms(self, net: str, sta: str, loc: str, cha: str, t1: Any, t2: Any) -> Stream:
        sid = f"FDSN:{net}_{sta}_{loc}_{cha[0]}_{cha[1]}_{cha[2]}"
        if sid == FORBIDDEN:
            raise PlatformError(403, "not allowed")
        if self.empty or sid not in self.traces:
            raise NoDataError(204, "no data")
        return super().get_waveforms(net, sta, loc, cha, t1, t2)


class Service:
    """The service's own client: the volcanoes only."""

    def volcanoes(self) -> list[dict[str, Any]]:
        return [volcano()]


def body(duration_s: float = 10.0, **kw: Any) -> dict[str, Any]:
    return {"volcano": "v1", "start": "2026-11-28T01:00:00Z", "end": str(T0 + duration_s), **kw}


class Served:
    def __init__(self, base: str, tokens: list[str]) -> None:
        self.base, self.tokens, self.kind, self.empty = base, tokens, "vt", False

    def call(self, payload: Any, who: str | None = "viewer@example.org", raw: bytes | None = None) -> tuple[int, Any]:
        data = raw if raw is not None else json.dumps(payload).encode()
        req = urllib.request.Request(f"{self.base}/v1/measure", data=data, method="POST")
        if who:
            req.add_header("Authorization", f"Bearer {token(who)}")
        try:
            with urllib.request.urlopen(req) as r:
                return int(r.status), json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())


@pytest.fixture
def served() -> Iterator[Served]:
    app = classifier.App(Service())  # type: ignore[arg-type]
    tokens: list[str] = []
    out = Served("", tokens)

    def reader(tok: str) -> Any:
        tokens.append(tok)
        return Waves(out.kind, out.empty)

    srv = serve("127.0.0.1:0", app, Authorizer("http://iam.invalid", ttl_s=0.0, fetch=iam), reader, lambda: True)
    out.base = f"http://127.0.0.1:{srv.server_address[1]}"
    yield out
    srv.shutdown()


def test_measures_are_the_classifiers(served: Served) -> None:
    status, out = served.call(body(10.0))
    assert status == 200
    s = classifier.settings(volcano())
    ev = {"time": str(T0), "duration_s": 10.0, "picks": []}
    assert out["features"] == event_measure(Waves("vt"), ev, s)  # type: ignore[arg-type]
    assert out["channels"] == SIDS and out["missing"] == [] and len(out["stations"]) == 3
    assert out["start"] == "2026-11-28T01:00:00Z" and out["end"] == "2026-11-28T01:00:10Z"
    assert out["suggestion"]["suggested_type"] == "VTB" and out["suggestion"]["method"] == "rules"
    assert served.tokens == [token("viewer@example.org")]


def shares(out: dict[str, Any]) -> dict[tuple[float, float], float]:
    return {(b["low_hz"], b["high_hz"]): b["share"] for b in out["bands"]}


def test_band_energies_and_envelope(served: Served) -> None:
    _, vt = served.call(body(10.0))
    b = shares(vt)
    assert len(b) == 5 and sum(b.values()) <= 1.0
    assert b[(4.0, 8.0)] + b[(8.0, 16.0)] > 0.7 and b[(0.5, 1.0)] < 0.05
    for st in vt["stations"]:
        assert sum(x["share"] for x in st["bands"]) <= 1.0
        env = st["envelope"]
        assert len(env["max"]) == 200
        assert env["peak_s"] == pytest.approx(30.2, abs=1.0)  # pre_s and the read's padding before the onset
        top = max(range(200), key=lambda i: env["max"][i] or 0)
        assert abs(top * env["bucket_s"] - 30) < 2 * env["bucket_s"]
        assert env["max"][0] < 3 < env["max"][top]
    served.kind = "lp"
    status, lp = served.call(body(15.0))
    assert status == 200 and lp["suggestion"]["suggested_type"] == "LF"
    b = shares(lp)
    assert b[(0.5, 1.0)] + b[(1.0, 2.0)] + b[(2.0, 4.0)] > 0.7 and b[(8.0, 16.0)] < 0.05


def test_bands_from_settings() -> None:
    v = {"id": "v1", "classification": {"bands_hz": [[1, 5], [5, 60]]}}
    assert classifier.settings(v).bands_hz == [(1.0, 5.0), (5.0, 60.0)]
    for bad in ([[5, 1]], [], [[1]], "x"):
        with pytest.raises(ValueError, match="bands_hz"):
            classifier.settings({"id": "v1", "classification": {"bands_hz": bad}})


def test_channels_without_data_are_missing(served: Served) -> None:
    status, out = served.call(body(channels=[SIDS[0], MISSING, FORBIDDEN]))
    assert status == 200
    assert out["channels"] == [SIDS[0]] and out["missing"] == [MISSING, FORBIDDEN]
    assert out["features"]["n_stations"] == 1
    served.empty = True
    assert served.call(body())[0] == 422


@pytest.mark.parametrize(
    "payload",
    [
        body(other=1),
        body(start="yesterday"),
        body(start="2026-11-28T01:00:00"),
        {"volcano": "v1", "start": str(T0)},
        body(-5.0),
        body(601.0),
        body(channels=[f"FDSN:XX_S{i:02d}_00_H_H_Z" for i in range(13)]),
        body(channels=["XX.ST01.00.HHZ"]),
        body(channels=[]),
        [1, 2],
    ],
)
def test_invalid_bodies(served: Served, payload: Any) -> None:
    status, out = served.call(payload)
    assert status == 400 and out["error"]


def test_unknown_volcano_and_bad_json(served: Served) -> None:
    assert served.call(body(volcano="nowhere"))[0] == 404
    assert served.call(None, raw=b"{not json")[0] == 400


def test_authorization(served: Served) -> None:
    assert served.call(body(), who=None)[0] == 401
    assert served.call(body(), who="stranger@example.org")[0] == 401
    status, out = served.call(body(), who="nobody@example.org")
    assert status == 403 and "classifier.measures.read" in out["error"]
    assert served.tokens == []


def test_health(served: Served) -> None:
    for path, code in (("/healthz", 200), ("/readyz", 200), ("/version", 200)):
        with urllib.request.urlopen(served.base + path) as r:
            assert r.status == code
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(served.base + "/v1/measure")
    assert e.value.code == 405


def test_spec_routes_and_permissions_agree() -> None:
    spec = yaml.safe_load((ROOT / "contracts/openapi/classifier.yaml").read_text())
    perms = yaml.safe_load((ROOT / "contracts/authz/permissions.yaml").read_text())["permissions"]
    documented = {(m.upper(), path): op["x-permission"] for path, ops in spec["paths"].items() for m, op in ops.items()}
    assert documented == ROUTES
    for (method, path), perm in ROUTES.items():
        assert f"{method} {path}" in perms[perm]["routes"], (perm, method, path)
    assert {k for k in perms if k.startswith("classifier.")} == set(ROUTES.values())
