"""Tests of the measures, the rules, the model and the follower, with synthetic signals. No platform needed."""

from __future__ import annotations

import os
from typing import Any

import numpy as np
import pytest
from kaldera import PlatformError
from obspy import Stream, Trace, UTCDateTime
from scipy.signal import butter, sosfiltfilt

import classifier

RATE = 100.0
T0 = UTCDateTime("2026-11-28T01:00:00")
SIDS = [f"FDSN:XX_ST0{i}_00_H_H_Z" for i in (1, 2, 3)]
MAPPING = {"vt": "VTB", "lp": "LF", "rockfall": "ROCKFALL", "noise": "NOISE", "hybrid": "MP"}


def band(rng: np.random.Generator, n: int, lo: float, hi: float) -> np.ndarray:
    sos = butter(4, [lo, hi], btype="bandpass", fs=RATE, output="sos")
    x = sosfiltfilt(sos, rng.standard_normal(n))
    return np.asarray(x / x.std())


def trace(sid: str, shape: np.ndarray, lo: float, hi: float, seed: int, length: float = 300.0) -> Trace:
    """Background noise plus band-limited signal with the given envelope from T0 (shape sampled at RATE)."""
    rng = np.random.default_rng(seed)
    n = int(length * RATE)
    start = int(60 * RATE)
    env = np.zeros(n)
    env[start : start + len(shape)] = shape[: n - start]
    data = band(rng, n, 0.5, 30) + 200 * env * band(rng, n, lo, hi)
    tr = Trace(data=data)
    net, rest = sid.removeprefix("FDSN:").split("_", 1)
    tr.stats.network, tr.stats.station = net, rest.split("_")[0]
    tr.stats.location, tr.stats.channel = "00", "HHZ"
    tr.stats.sampling_rate = RATE
    tr.stats.starttime = T0 - 60
    return tr


def impulsive(decay_s: float, length_s: float) -> np.ndarray:
    t = np.arange(int(length_s * RATE)) / RATE
    return np.asarray(np.minimum(t / 0.2, 1.0) * np.exp(-np.maximum(t - 0.2, 0) / decay_s))


def emergent(rise_s: float, length_s: float) -> np.ndarray:
    t = np.arange(int(length_s * RATE)) / RATE
    return np.asarray(np.where(t < rise_s, t / rise_s, np.exp(-(t - rise_s) / ((length_s - rise_s) / 4))))


SIGNALS: dict[str, tuple[np.ndarray, float, float, float]] = {
    "vt": (impulsive(1.5, 12), 4.0, 18.0, 10.0),
    "lp": (emergent(3.0, 16), 0.8, 2.5, 15.0),
    "rockfall": (emergent(20.0, 70), 4.0, 25.0, 70.0),
    "noise": (np.zeros(10), 1, 2, 10.0),
}


def event(kind: str, with_s: bool = False) -> dict[str, Any]:
    picks = [{"sid": sid, "phase": "P", "time": str(T0 + 0.1 * i)} for i, sid in enumerate(SIDS)]
    if with_s:
        picks += [{"sid": sid, "phase": "S", "time": str(T0 + 1.0 + 0.15 * i)} for i, sid in enumerate(SIDS)]
    return {
        "id": f"ev-{kind}",
        "version": 2,
        "volcano": "v1",
        "time": str(T0),
        "duration_s": SIGNALS[kind][3],
        "type": "AUTO",
        "evaluation_status": "preliminary",
        "picks": picks,
    }


class FakeClient:
    def __init__(self, kind: str) -> None:
        shape, lo, hi, _ = SIGNALS[kind]
        self.traces = {sid: trace(sid, shape, lo, hi, seed=i) for i, sid in enumerate(SIDS)}
        self.written: list[tuple[str, dict[str, Any]]] = []
        self.conflicts = 0
        self.event: dict[str, Any] = {}

    def get_waveforms(self, net: str, sta: str, loc: str, cha: str, t1: Any, t2: Any) -> Stream:
        tr = self.traces[f"FDSN:{net}_{sta}_{loc}_{cha[0]}_{cha[1]}_{cha[2]}"].copy()
        return Stream([tr.trim(t1, t2)])

    def set_classification(self, event_id: str, **body: Any) -> dict[str, Any]:
        if self.conflicts:
            self.conflicts -= 1
            raise PlatformError(409, "changed")
        self.written.append((event_id, body))
        return {}

    def get_event(self, event_id: str) -> dict[str, Any]:
        return {**self.event, "version": self.event["version"] + 1}


def volcano(mapping: dict[str, str] | None = None) -> dict[str, Any]:
    return {"id": "v1", "classification": {"streams": SIDS, "mapping": MAPPING if mapping is None else mapping}}


def run(kind: str, with_s: bool = False, mapping: dict[str, str] | None = None) -> dict[str, Any] | None:
    s = classifier.settings(volcano(mapping))
    return classifier.classify(FakeClient(kind), event(kind, with_s), s, classifier.Models())  # type: ignore[arg-type]


def test_impulsive_high_frequency_with_s_is_vt() -> None:
    c = run("vt", with_s=True)
    assert c is not None
    f = c["features"]
    assert c["signal_class"] == "vt" and c["suggested_type"] == "VTB" and c["method"] == "rules"
    assert f["fi"] > 0 and f["rise_s"] < 1.0 and f["has_s"] == 1 and f["n_stations"] == 3
    assert f["sp_s"] == pytest.approx(1.05, abs=0.01)
    assert f["kurtosis"] > 4 and 4 < f["centroid_hz"] < 18
    assert c["based_on_version"] == 2 and 0.5 <= c["confidence"] <= 1


def test_emergent_low_frequency_is_lp() -> None:
    c = run("lp")
    assert c is not None and c["signal_class"] == "lp" and c["suggested_type"] == "LF"
    assert c["features"]["fi"] < -1 and c["features"]["rise_s"] > 1.5 and c["features"]["peak_hz"] < 3


def test_long_emergent_broadband_is_rockfall() -> None:
    c = run("rockfall")
    assert c is not None and c["signal_class"] == "rockfall" and c["suggested_type"] == "ROCKFALL"
    assert c["features"]["duration_s"] > 40 and c["features"]["rise_s"] > 10


def test_noise_is_noise() -> None:
    c = run("noise")
    assert c is not None and c["signal_class"] == "noise" and c["features"]["snr"] < 3


def test_class_without_mapping_is_not_suggested() -> None:
    assert run("vt", with_s=True, mapping={"lp": "LF"}) is None


def test_confidence_falls_near_a_threshold() -> None:
    s = classifier.settings(volcano())
    far = {"snr": 100.0, "fi": 0.8, "rise_s": 0.3, "duration_s": 10.0, "peak_hz": 8.0}
    near = {**far, "fi": -0.38}
    d_far, d_near = classifier.decide(far, s), classifier.decide(near, s)
    assert d_far.signal_class == d_near.signal_class == "vt"
    assert d_far.confidence > 0.9 > 0.6 > d_near.confidence
    assert d_near.alternative == "hybrid"


def test_settings_reject_unknown_names() -> None:
    with pytest.raises(ValueError):
        classifier.settings({"id": "v", "classification": {"thresholds": {"nope": 1}}})
    with pytest.raises(ValueError):
        classifier.settings({"id": "v", "classification": {"mapping": {"quake": "X"}}})
    s = classifier.settings({"id": "v", "magnitude": {"streams": SIDS}})
    assert s.streams == SIDS and s.mode == "rules"


def synthetic(rng: np.random.Generator, kind: str) -> dict[str, float]:
    centre = {"A": (0.5, 0.3, 10.0), "B": (-1.3, 3.0, 15.0), "C": (0.0, 20.0, 80.0)}[kind]
    fi, rise, dur = centre
    return {
        "fi": fi + rng.normal(0, 0.2),
        "rise_s": max(0.05, rise + rng.normal(0, rise / 5)),
        "duration_s": max(1.0, dur + rng.normal(0, dur / 5)),
        "snr": 50 + rng.normal(0, 5),
    }


def test_model_round_trip(tmp_path: Any) -> None:
    rng = np.random.default_rng(1)
    examples = [(synthetic(rng, k), k) for k in "ABC" for _ in range(40)]
    examples += [(synthetic(rng, "A"), "RARE") for _ in range(5)]
    m, report = classifier.train(examples, min_examples=30, folds=5)
    assert report["types"] == ["A", "B", "C"] and report["excluded"] == {"RARE": 5}
    assert report["per_type"]["B"]["recall"] > 0.9 and len(report["confusion"]["matrix"]) == 3
    path = str(tmp_path / "v1.joblib")
    rpath = classifier.model.save(m, report, path)
    assert os.path.exists(rpath)
    loaded = classifier.Models()
    best, p, probs = classifier.predict(loaded.get(path), {"fi": -1.3, "rise_s": 3.0, "duration_s": 15.0, "snr": 50})
    assert best == "B" and p > 0.8 and set(probs) == {"A", "B", "C"}
    vt = {"fi": 0.5, "rise_s": 0.3, "duration_s": 10.0, "snr": 50, "peak_hz": 8.0}
    cfg = {"mode": "model", "model": path, "mapping": {"vt": "A"}}
    c = classifier.suggest(vt, classifier.settings({"id": "v1", "classification": cfg}), loaded)
    assert (
        c is not None and c["method"] == "model" and c["suggested_type"] == "A" and c["model"].startswith("v1.joblib@")
    )
    # A type too rare to train on stays with the rules.
    cfg["mapping"] = {"vt": "RARE"}
    c = classifier.suggest(vt, classifier.settings({"id": "v1", "classification": cfg}), loaded)
    assert c is not None and c["method"] == "rules" and c["suggested_type"] == "RARE"


def test_agreement() -> None:
    a = classifier.agreement([("VTB", "VTB"), ("VTB", "LF"), ("LF", "LF"), ("LF", "LF")])
    assert a["agreement"] == 0.75 and a["per_type"]["LF"]["recall"] == pytest.approx(2 / 3, abs=1e-3)
    assert a["per_type"]["VTB"]["precision"] == 0.5


def test_follower_classifies_new_or_repicked_events_only() -> None:
    client = FakeClient("vt")
    app = classifier.App(client)  # type: ignore[arg-type]
    app.settings = {"v1": classifier.settings(volcano())}
    ev = event("vt", with_s=True)
    assert app.wanted("create", ev)
    client.event = {**ev, "version": 1}
    app.on_change("create", ev)
    assert not client.written and app.pending  # waits for the window's data
    app.work(UTCDateTime().timestamp + 3e8)
    assert len(client.written) == 1 and not app.pending
    typed = {**ev, "version": 3, "type": "VTA"}
    assert not app.wanted("update", typed)  # only the type changed
    assert not app.wanted("classify", ev) and not app.wanted("measure", ev)
    assert not app.wanted("create", {**ev, "deleted_at": "2026-11-28T02:00:00Z"})
    moved = {**typed, "picks": [{**ev["picks"][0], "time": str(T0 + 0.3)}, *ev["picks"][1:]]}
    assert app.wanted("update", moved)
    assert not app.wanted("create", {**ev, "classification": {"based_on_version": 2}})


def test_follower_retries_once_after_a_conflict() -> None:
    client = FakeClient("vt")
    client.event = event("vt", with_s=True)
    client.conflicts = 1
    app = classifier.App(client)  # type: ignore[arg-type]
    app.settings = {"v1": classifier.settings(volcano())}
    app.process(client.event)
    ((eid, body),) = client.written
    assert eid == "ev-vt" and body["based_on_version"] == 3


class CatalogueClient:
    """Lists events per catalogue; only "study" turns the application's task on."""

    def __init__(self, task: str) -> None:
        self.task = task
        self.listed: list[str] = []

    def catalogues(self) -> list[dict[str, Any]]:
        return [
            {"id": "main", "settings": {"automatic": []}},
            {"id": "study", "settings": {"automatic": [self.task]}},
            {"id": "other", "settings": {"automatic": []}},
        ]

    def list_events(self, vid: str, start: Any, end: Any, catalogue: str = "main") -> list[dict[str, Any]]:
        self.listed.append(catalogue)
        return []


def test_follows_main_and_catalogues_that_turn_classifying_on() -> None:
    client = CatalogueClient("classify")
    app = classifier.App(client)  # type: ignore[arg-type]
    app.catalogues.refresh()
    queued: list[str] = []
    app.defer = lambda ev: queued.append(ev["id"])  # type: ignore[method-assign]
    ev = event("vt", with_s=True)
    for i, cat in enumerate(["main", "study", "other"]):
        app.on_change("create", {**ev, "id": f"e{i}", "catalogue": cat})
    assert queued == ["e0", "e1"]
    app.settings = {"v1": classifier.settings(volcano())}
    app.refresh = lambda: None  # type: ignore[method-assign]
    app.catch_up(T0.datetime, (T0 + 60).datetime)
    assert client.listed == ["main", "study"]


class Follower:
    def is_leader(self) -> bool:
        return False

    def add_listener(self, fn: Any) -> None:
        pass


def test_a_replica_that_lost_the_lead_drops_its_queue() -> None:
    client = FakeClient("vt")
    app = classifier.App(client)  # type: ignore[arg-type]
    app.settings = {"v1": classifier.settings(volcano())}
    ev = event("vt", with_s=True)
    client.event = {**ev, "version": 1}
    app.on_change("create", ev)
    assert app.pending
    app.leader = Follower()
    app.work(UTCDateTime().timestamp + 3e8)
    assert not client.written and not app.pending  # the new leader classifies it when it catches up
