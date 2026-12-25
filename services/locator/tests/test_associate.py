"""Tests of the associator: synthetic pick sets with known events among noise picks, scored by precision and recall."""

from __future__ import annotations

import math
from collections import Counter
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pytest

from locator.associate import APick, Group, TravelTimes, Tuning, associate, layered_time
from locator.associating import Associating, to_event
from locator.config import Layer, Model, from_volcano
from locator.geometry import Frame, Station
from locator.locate import Settings

SETTINGS = Settings(summit_lat=-7.5407, summit_lon=100.4457, summit_elevation_m=2930, vp_km_s=2.5, vp_vs=1.73)
FRAME = Frame(SETTINGS.summit_lat, SETTINGS.summit_lon)
STATIONS = {
    f"XX_{c}": Station(f"XX_{c}", lat, lon, el)
    for c, lat, lon, el in [
        ("ST01", -7.5462, 100.4368, 2410),
        ("ST02", -7.5216, 100.4621, 2280),
        ("ST03", -7.559, 100.471, 1900),
        ("ST04", -7.5105, 100.429, 1750),
        ("ST05", -7.585, 100.455, 1150),
        ("ST06", -7.575, 100.41, 1100),
        ("ST07", -7.53, 100.48, 1500),
        ("ST08", -7.555, 100.43, 2000),
    ]
}
MODEL = Model("volcano1", (Layer(-3.0, 2.2), Layer(1.0, 3.2), Layer(4.0, 4.5, 1.75), Layer(10.0, 5.8)))
T0 = datetime(2026, 11, 28, 1, 0, 0, tzinfo=timezone.utc).timestamp()


def true_times(model: Model | None, src: tuple[float, float, float]) -> dict[str, tuple[float, float]]:
    """Exact P and S travel times from a source (east, north, up km) to each station."""
    out = {}
    for code, st in STATIONS.items():
        xyz = FRAME.to_local(st.latitude, st.longitude, st.elevation_m)
        if model is None:
            d = math.dist(xyz, src)
            out[code] = (d / SETTINGS.vp_km_s, d / (SETTINGS.vp_km_s / SETTINGS.vp_vs))
        else:
            s = np.array([src])
            out[code] = (float(layered_time(model, "P", s, xyz)[0]), float(layered_time(model, "S", s, xyz)[0]))
    return out


def scenario(
    model: Model | None, seed: int, events: int = 25, noise_picks: int = 60, sigma: float = 0.08, drop: float = 0.1
) -> tuple[list[APick], dict[str, int]]:
    """Events at random places and times over 20 minutes (some only seconds apart), their picks with timing noise
    and missing ones, and noise picks at random times. Returns the picks and each pick's event (-1 for noise)."""
    rng = np.random.default_rng(seed)
    picks: list[APick] = []
    label: dict[str, int] = {}
    t = T0
    for k in range(events):
        t += float(rng.uniform(4, 90))
        r, az = rng.uniform(0, 6), rng.uniform(0, 2 * math.pi)
        src = (r * math.sin(az), r * math.cos(az), -float(rng.uniform(0, 8)))
        for code, (tp, ts) in true_times(model, src).items():
            for phase, tt in (("P", tp), ("S", ts)):
                if rng.random() < drop:
                    continue
                pid = f"e{k}-{code}-{phase}"
                picks.append(APick(pid, code, phase, t + tt + float(rng.normal(0, sigma))))
                label[pid] = k
    for n in range(noise_picks):
        pid = f"noise{n}"
        code = sorted(STATIONS)[int(rng.integers(len(STATIONS)))]
        picks.append(
            APick(pid, code, "P" if rng.random() < 0.6 else "S", T0 + float(rng.uniform(0, max(t - T0 + 30, 600.0))))
        )
        label[pid] = -1
    return picks, label


def score(groups: list[Group], label: dict[str, int], events: int, min_p: int) -> tuple[float, float, float]:
    """Event recall, event precision and pick precision. A group is an event's when most of its picks are; an event
    is found when a group is its own with at least min_p of its P picks."""
    found: set[int] = set()
    true_groups = 0
    right = total = 0
    for g in groups:
        owner, n = Counter(label[p.id] for p in g.picks).most_common(1)[0]
        total += len(g.picks)
        right += n if owner >= 0 else 0
        if owner >= 0:
            true_groups += 1
            if sum(label[p.id] == owner and p.phase == "P" for p in g.picks) >= min_p:
                found.add(owner)
    return len(found) / events, true_groups / max(1, len(groups)), right / max(1, total)


@pytest.mark.parametrize("model", [None, MODEL], ids=["homogeneous", "layered"])
def test_precision_and_recall(model: Model | None) -> None:
    tuning = Tuning(min_stations=3, min_p=3, p_tolerance_s=0.4, s_tolerance_s=0.8, grid_km=1.0, window_s=30)
    tt = TravelTimes(SETTINGS, STATIONS, sorted(STATIONS), tuning.grid_km, model)
    recalls, precisions, pick_precisions = [], [], []
    for seed in range(4):
        picks, label = scenario(model, seed)
        groups = associate(picks, tt, tuning)
        r, p, pp = score(groups, label, 25, tuning.min_p)
        recalls.append(r)
        precisions.append(p)
        pick_precisions.append(pp)
    print(f"recall {np.mean(recalls):.3f} precision {np.mean(precisions):.3f} picks {np.mean(pick_precisions):.3f}")
    assert np.mean(recalls) >= 0.95
    assert np.mean(precisions) >= 0.95
    assert np.mean(pick_precisions) >= 0.95


def test_deterministic_and_order_free() -> None:
    tuning = Tuning()
    tt = TravelTimes(SETTINGS, STATIONS, sorted(STATIONS), 1.0, MODEL)
    picks, _ = scenario(MODEL, 7)
    a = associate(picks, tt, tuning)
    b = associate(list(reversed(picks)), tt, tuning)
    assert a == b and a


def test_noise_alone_makes_no_events() -> None:
    tt = TravelTimes(SETTINGS, STATIONS, sorted(STATIONS), 1.0)
    picks, _ = scenario(None, 3, events=0, noise_picks=40)
    assert associate(picks, tt, Tuning(min_stations=4, min_p=4)) == []


def test_each_pick_goes_to_one_event_and_the_source_is_near() -> None:
    tt = TravelTimes(SETTINGS, STATIONS, sorted(STATIONS), 0.5)
    src = (1.5, -2.0, -3.0)
    picks = [
        APick(f"{c}-{ph}", c, ph, T0 + t)
        for c, (tp, ts) in true_times(None, src).items()
        for ph, t in (("P", tp), ("S", ts))
    ]
    (g,) = associate(picks, tt, Tuning())
    assert len(g.picks) == len(picks)
    assert math.dist(g.xyz, src) < 1.0 and abs(g.t0 - T0) < 0.3


def test_layered_time_matches_homogeneous_in_one_layer() -> None:
    one = Model("one", (Layer(-5.0, 2.5),))
    src = np.array([[1.0, 2.0, -3.0], [0.0, 0.0, 2.0]])
    sta = (4.0, -1.0, 1.5)
    d = np.linalg.norm(src - np.array(sta)[None, :], axis=1)
    assert np.allclose(layered_time(one, "P", src, sta), d / 2.5)
    assert np.allclose(layered_time(one, "S", src, sta), d / (2.5 / 1.73))


def test_event_body_links_picks_by_id() -> None:
    tt = TravelTimes(SETTINGS, STATIONS, sorted(STATIONS), 1.0)
    src = (0.0, 0.0, -2.0)
    raw = {}
    picks = []
    for c, (tp, _ts) in true_times(None, src).items():
        pid = f"id-{c}"
        when = datetime.fromtimestamp(T0 + tp, timezone.utc).isoformat().replace("+00:00", "Z")
        raw[pid] = {"id": pid, "sid": f"FDSN:{c}_00_H_H_Z", "phase": "P", "time": when, "mode": "automatic"}
        picks.append(APick(pid, c, "P", T0 + tp))
    (g,) = associate(picks, tt, Tuning())
    body = to_event("volcano1", g, raw)
    assert body["method"] == "assoc-grid-v1" and body["type"] == "AUTO" and body["evaluation_mode"] == "automatic"
    assert sorted(p["id"] for p in body["picks"]) == sorted(raw)


class FakeClient:
    def __init__(self, volcano: dict[str, Any], picks: list[dict[str, Any]]) -> None:
        self.volcano, self.picks, self.posted = volcano, picks, []  # type: ignore[var-annotated]

    def volcanoes(self) -> list[dict[str, object]]:
        return [self.volcano]

    def list_picks(self, volcano: str, start: object, end: object, state: str = "all") -> list[dict[str, object]]:
        assert state == "unassociated"
        return self.picks

    def post_automatic(self, body: dict[str, object]) -> tuple[str, dict[str, object]]:
        self.posted.append(body)
        return "created", {"id": "ev1"}


class FakeApp:
    def __init__(self, client: FakeClient, volcano: dict[str, Any]) -> None:
        self.client = client
        v = from_volcano(volcano)
        assert v is not None
        self.volcanoes = {v.id: v}
        self.stations = STATIONS

    def load_stations(self) -> None:
        pass


def test_loop_posts_only_for_volcanoes_that_turn_it_on() -> None:
    src = (0.5, 0.5, -1.0)
    picks = []
    for c, (tp, ts) in true_times(None, src).items():
        for ph, t in (("P", tp), ("S", ts)):
            when = datetime.fromtimestamp(T0 + t, timezone.utc).isoformat().replace("+00:00", "Z")
            picks.append({"id": f"{c}{ph}", "sid": f"FDSN:{c}_00_H_H_Z", "phase": ph, "time": when})
    loc = {"summit": {"lat": SETTINGS.summit_lat, "lon": SETTINGS.summit_lon, "elevation_m": 2930}, "vp_km_s": 2.5}
    on = {"id": "volcano1", "location": loc, "picks": {"associator": {"enabled": True}}}
    client = FakeClient(on, picks)
    loop = Associating(FakeApp(client, on), lambda: True)  # type: ignore[arg-type]
    assert loop.poll(datetime.now(timezone.utc)) == 1 and len(client.posted[0]["picks"]) == 16
    off = {"id": "volcano1", "location": loc}
    client = FakeClient(off, picks)
    assert Associating(FakeApp(client, off), lambda: True).poll(datetime.now(timezone.utc)) == 0  # type: ignore[arg-type]


def test_an_unchanged_event_is_not_located_again() -> None:
    from locator.follower import located_now

    picks = [
        {"id": "a", "sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P"},
        {"id": "b", "sid": "FDSN:XX_ST02_00_H_H_Z", "phase": "S"},
        {"id": "c", "sid": "FDSN:XX_ST02_00_H_H_Z", "phase": "end"},
        {"id": "d", "sid": "FDSN:YY_FAR_00_H_H_Z", "phase": "P"},  # an unknown station: never located
    ]
    old = {"method": "m", "created_at": "2026-11-28T01:00:00Z", "arrivals": [{"pick_id": "a"}]}
    new = {"method": "m", "created_at": "2026-11-28T01:05:00Z", "arrivals": [{"pick_id": "a"}, {"pick_id": "b"}]}
    ev = {"picks": picks, "origins": [old, new]}
    assert located_now(ev, "m", set(STATIONS))
    assert not located_now(ev, "other", set(STATIONS))
    assert not located_now({**ev, "origins": [old]}, "m", set(STATIONS))
