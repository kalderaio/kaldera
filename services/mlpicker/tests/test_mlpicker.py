"""Tests of the windowing, de-duplication and association, with a fake model; and the real model when installed."""

from __future__ import annotations

import os

import numpy as np
import pytest
from obspy import Stream, Trace, UTCDateTime

import mlpicker

RATE = 100.0
T0 = UTCDateTime("2026-11-28T01:00:00")


def records(station: str, seconds: int, data: dict[str, np.ndarray] | None = None) -> list[Trace]:
    """One-second records of three components."""
    out: list[Trace] = []
    for comp in "ZNE":
        x = data[comp] if data else np.random.default_rng(len(out)).normal(0, 100, int(seconds * RATE))
        for k in range(seconds):
            tr = Trace(data=x[int(k * RATE) : int((k + 1) * RATE)].astype(np.int32))
            tr.stats.network, tr.stats.station, tr.stats.location, tr.stats.channel = "XX", station, "00", "HH" + comp
            tr.stats.sampling_rate = RATE
            tr.stats.starttime = T0 + k
            out.append(tr)
    return out


def interleave(*streams: list[Trace]) -> list[Trace]:
    return sorted((tr for s in streams for tr in s), key=lambda tr: (tr.stats.starttime, tr.id))


class FakeModel:
    """Picks P at onset+delay and S 1.5 s later for each station, if inside the window; records the windows."""

    def __init__(self, onsets: list[float], delays: dict[str, float]) -> None:
        self.onsets, self.delays = onsets, delays
        self.windows: list[tuple[str, float, float, int]] = []

    def __call__(self, st: Stream) -> list[mlpicker.Pick]:
        tr = st[0]
        station = f"{tr.stats.network}_{tr.stats.station}_{tr.stats.location}"
        t0, t1 = float(tr.stats.starttime.timestamp), float(tr.stats.endtime.timestamp)
        self.windows.append((station, t0, t1, len(st)))
        out = []
        for on in self.onsets:
            p = float(T0.timestamp) + on + self.delays[tr.stats.station]
            for phase, t, prob in (("P", p, 0.9), ("S", p + 1.5, 0.7)):
                if t0 <= t <= t1:
                    out.append(mlpicker.Pick(station, phase, t, prob, 0.4))
        return out


def run(
    delays: dict[str, float], onsets: list[float], seconds: int = 240, min_stations: int = 3
) -> tuple[FakeModel, list[list[mlpicker.Pick]]]:
    model = FakeModel(onsets, delays)
    picker = mlpicker.Picker(model, min_stations)
    events = []
    for tr in interleave(*(records(s, seconds) for s in delays)):
        events += picker.feed(tr)
    return model, events


def test_windows() -> None:
    model, _ = run({"ST01": 0.0}, [], seconds=130, min_stations=1)
    ends = [w[2] for w in model.windows]
    assert all(w[3] == 3 for w in model.windows)  # all three components
    assert all(abs((e - s) - mlpicker.WINDOW_S) < 0.02 for _, s, e, _ in model.windows)
    assert np.allclose(np.diff(ends), mlpicker.STEP_S, atol=0.02)  # advancing by the step


def test_event_with_p_and_s() -> None:
    delays = {"ST01": 0.0, "ST02": 0.6, "ST03": 1.2, "ST04": 0.3}
    _, events = run(delays, [95.0])
    assert len(events) == 1  # each pick seen in two windows, kept once
    picks = events[0]
    assert sorted(p.phase for p in picks) == ["P"] * 4 + ["S"] * 4
    ev = mlpicker.to_event("volcano1", picks, "instance")
    assert ev["type"] == "AUTO" and ev["method"] == "phasenet-instance-v1" and ev["evaluation_mode"] == "automatic"
    assert abs(UTCDateTime(ev["time"]) - (T0 + 95)) < 0.01
    assert ev["first_station"] == "FDSN:XX_ST01_00_H_H_Z"
    assert all(p["sid"].endswith("_H_H_Z") and p["uncertainty_s"] == 0.2 for p in ev["picks"])
    assert sorted({p["probability"] for p in ev["picks"]}) == [0.7, 0.9]
    assert "ST03 S 0.70" in ev["note"]


def test_two_stations_are_not_enough_and_events_separate() -> None:
    _, events = run({"ST01": 0.0, "ST02": 0.5}, [95.0])
    assert events == []
    _, events = run({"ST01": 0.0, "ST02": 0.5, "ST03": 0.9}, [70.0, 150.0], seconds=260)
    assert len(events) == 2


def test_dedupe_keeps_the_more_probable() -> None:
    a = mlpicker.Associator(1)
    a.add([mlpicker.Pick("XX_ST01_00", "P", 100.0, 0.6, 0.3)])
    a.add([mlpicker.Pick("XX_ST01_00", "P", 100.3, 0.9, 0.3), mlpicker.Pick("XX_ST01_00", "P", 105.0, 0.7, 0.3)])
    assert sorted((p.time, p.prob) for p in a.picks) == [(100.3, 0.9), (105.0, 0.7)]


@pytest.mark.skipif(not os.environ.get("MLPICKER_REAL_MODEL"), reason="set MLPICKER_REAL_MODEL=1 (needs SeisBench)")
def test_real_phasenet_on_a_synthetic_quake(monkeypatch: pytest.MonkeyPatch) -> None:
    """PhaseNet picks an impulsive synthetic event on three stations: P and S where they are.

    It gives this synthetic's S 0.3 to 0.7, so the test lowers the S threshold: it checks where the picks are, not
    how often a model trained on real earthquakes is convinced by a synthetic.
    """
    monkeypatch.setitem(mlpicker.THRESHOLD, "S", 0.25)
    model = mlpicker.load_model("instance", 2)
    picker = mlpicker.Picker(model, 3)
    rng = np.random.default_rng(1)
    streams = []
    for i, sta in enumerate(("ST01", "ST02", "ST03")):
        n = int(240 * RATE)
        data = {c: rng.normal(0, 50, n) for c in "ZNE"}
        t = np.arange(n) / RATE
        p_on, s_on = 100.0 + 0.5 * i, 101.6 + 0.9 * i
        for c, (ap, as_) in {"Z": (4000, 3000), "N": (1500, 6000), "E": (1200, 5500)}.items():
            for on, amp, f, tau in ((p_on, ap, 9.0, 1.2), (s_on, as_, 5.0, 2.5)):
                dt = t - on
                env = np.where(dt > 0, (1 - np.exp(-dt / 0.03)) * np.exp(-np.clip(dt, 0, None) / tau), 0)
                data[c] += amp * env * np.sin(2 * np.pi * f * dt + i)
        streams.append(records(sta, 240, data))
    events = [e for tr in interleave(*streams) for e in picker.feed(tr)]
    assert len(events) == 1
    ps = {(p.station, p.phase): p.time - float(T0.timestamp) for p in events[0]}
    s_found = 0
    for i, sta in enumerate(("ST01", "ST02", "ST03")):
        assert abs(ps[(f"XX_{sta}_00", "P")] - (100.0 + 0.5 * i)) < 0.3
        s = ps.get((f"XX_{sta}_00", "S"))
        if s is not None:
            assert abs(s - (101.6 + 0.9 * i)) < 0.5
            s_found += 1
    assert s_found == 3


def test_follower_buffers_without_running_the_model() -> None:
    """A follower's windows advance with the leader's but the model never runs; once it leads, it picks at once."""
    delays = {"ST01": 0.0, "ST02": 0.6, "ST03": 1.2}
    model = FakeModel([150.0], delays)
    picker = mlpicker.Picker(model, 3)
    recs = interleave(*(records(s, 240) for s in delays))
    cut = next(i for i, tr in enumerate(recs) if tr.stats.starttime >= T0 + 120)
    assert sum(len(picker.feed(tr, infer=False)) for tr in recs[:cut]) == 0
    assert model.windows == [] and picker.last_window > 0  # ready, without the model's cost
    events = [ev for tr in recs[cut:] for ev in picker.feed(tr)]
    assert len(events) == 1
    assert min(w[1] for w in model.windows) < float((T0 + 120).timestamp)  # its first window had full buffers


def test_volcanoes_route_by_station_and_channel_pattern() -> None:
    pickers = mlpicker.VolcanoPickers(lambda st: [])
    on = {"enabled": True, "channels": "HH?", "min_stations": 2}
    pickers.apply(
        {"a": {"stations": ["XX.ST01"], "mlpicker": on}, "b": {"stations": ["XX.ST02"], "mlpicker": {"enabled": False}}}
    )
    assert pickers.select() == "XX_ST01:HH?"
    assert pickers.pickers["a"].assoc.min_stations == 2
    pickers.apply({})
    assert pickers.select() == "" and not pickers.pickers


class FakeCatalogue:
    def __init__(self) -> None:
        self.picks: list[dict[str, object]] = []

    def post_picks(self, volcano: str, picks: list[dict[str, object]]) -> list[dict[str, object]]:
        out = [{**p, "id": f"pk{len(self.picks) + i}"} for i, p in enumerate(picks)]
        self.picks += out
        return out


def test_every_pick_is_stored_once() -> None:
    """Picks of an event, and picks of no event, are stored once each; the event links the stored ids."""
    delays = {"ST01": 0.0, "ST02": 0.6, "ST03": 1.2}
    model = FakeModel([100.0], {**delays, "ST04": 30.0})
    picker = mlpicker.Picker(model, 3)
    catalogue = FakeCatalogue()
    store = mlpicker.PickStore(catalogue, "volcano1", "instance")  # type: ignore[arg-type]
    events = []
    for tr in interleave(*(records(s, 300) for s in [*delays, "ST04"])):
        evs = picker.feed(tr)
        for ev in evs:
            ids = store.store(ev)
            events.append(mlpicker.to_event("volcano1", ev, "instance", ids=ids))
        store.store(picker.take_final())
    assert len(events) == 1
    # Three stations' P and S, and the lone station's P and S, which make no event.
    assert len(catalogue.picks) == 8
    assert len({(p["sid"], p["phase"], p["time"]) for p in catalogue.picks}) == 8
    linked = [p["id"] for p in events[0]["picks"]]
    assert len(linked) == 6 and set(linked) <= {p["id"] for p in catalogue.picks}
    assert all(p["method"] == "phasenet-instance-v1" for p in catalogue.picks)


def test_associator_setting_turns_event_posting_off() -> None:
    on = {"enabled": True}
    plans = mlpicker.plans({"a": {"stations": ["XX.ST01"], "mlpicker": on, "picks": {"associator": {"enabled": True}}}})
    assert plans["a"].associate
    assert not mlpicker.plans({"a": {"stations": ["XX.ST01"], "mlpicker": on}})["a"].associate
