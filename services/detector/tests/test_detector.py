"""Tests of the detector with synthetic signals. No platform needed."""

from __future__ import annotations

import numpy as np
from obspy import Trace, UTCDateTime
from obspy.signal.trigger import recursive_sta_lta
from scipy import signal

import detector

RATE = 100.0
T0 = UTCDateTime("2026-11-28T01:00:00")


def noise(n: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).normal(0, 200, n) + 5000  # an offset, as raw counts have


def burst(x: np.ndarray, at_s: float, length_s: float, amp: float, seed: int) -> None:
    i, n = int(at_s * RATE), int(length_s * RATE)
    t = np.arange(n) / RATE
    env = (1 - np.exp(-t / 0.05)) * np.exp(-t / (length_s / 4))
    x[i : i + n] += amp * env * np.sin(2 * np.pi * 6 * t + seed)


def records(sta: str, x: np.ndarray, start: UTCDateTime = T0, size: int = 412) -> list[Trace]:
    out = []
    for k in range(0, len(x), size):
        tr = Trace(data=x[k : k + size].astype(np.int32))
        tr.stats.network, tr.stats.station, tr.stats.location, tr.stats.channel = "XX", sta, "00", "HHZ"
        tr.stats.sampling_rate = RATE
        tr.stats.starttime = start + k / RATE
        out.append(tr)
    return out


def test_channel_matches_obspy() -> None:
    x = noise(9000, 1)
    burst(x, 60, 20, 8000, 1)
    ch = detector.Channel(RATE)
    got = np.concatenate([ch.feed(float((T0 + k / RATE).timestamp), x[k : k + 300]) for k in range(0, len(x), 300)])
    y = signal.sosfilt(ch.sos, x - x[:300].mean())
    want = recursive_sta_lta(y, int(detector.STA_S * RATE), int(detector.LTA_S * RATE))
    # Identical to ObsPy until the trigger (the burst at 60 s), after which the LTA is frozen.
    on = int(np.argmax(got > detector.TRIGGER_ON))
    assert 6000 <= on < 6100
    assert np.allclose(got[3000 : on + 1], want[3000 : on + 1], rtol=1e-9)
    assert got[: int(detector.LTA_S * RATE)].max() == 0  # silent while the long window fills
    assert got[on : on + 600].max() > want[on : on + 600].max()  # measured against the noise before it


def rockfall(x: np.ndarray, at_s: float, length_s: float, amp: float, seed: int) -> None:
    """An emergent spindle of broadband energy that swells and fades, as the simulator's rockfalls do."""
    i, n = int(at_s * RATE), int(length_s * RATE)
    t = np.arange(n) / RATE
    env = np.sin(np.pi * t / length_s) ** 2 * (1 + 0.6 * np.sin(2 * np.pi * t / 7.3))
    x[i : i + n] += amp * env * np.random.default_rng(seed).normal(0, 1, n)


def run(stations: dict[str, float], seconds: int = 180, shape: str = "burst") -> list[dict[str, object]]:
    det = detector.Detector(min_stations=3)
    streams = []
    for k, (sta, delay) in enumerate(stations.items()):
        x = noise(int(seconds * RATE), k + 10)
        if shape == "burst":
            burst(x, 90 + delay, 25, 20000, k)
        else:
            rockfall(x, 60 + delay, 70, 3000, k)
        streams.append(records(sta, x))
    out: list[dict[str, object]] = []
    for i in range(len(streams[0])):  # interleaved, as SeedLink delivers them
        for recs in streams:
            out += det.feed(recs[i])
    return out


def test_network_event() -> None:
    evs = run({"ST01": 0.0, "ST02": 0.8, "ST03": 1.5, "ST04": 0.4})
    assert len(evs) == 1
    ev = detector.to_event("volcano1", evs[0])
    assert ev["type"] == "AUTO" and ev["evaluation_mode"] == "automatic" and ev["evaluation_status"] == "preliminary"
    assert ev["catalogue"] == "main"
    assert abs(UTCDateTime(ev["time"]) - (T0 + 90)) < 0.5
    assert 5 < float(ev["duration_s"]) < 60
    picks = {p["sid"]: UTCDateTime(p["time"]) - T0 for p in ev["picks"]}
    assert set(picks) == {f"FDSN:XX_ST0{i}_00_H_H_Z" for i in (1, 2, 3, 4)}
    assert abs(picks["FDSN:XX_ST03_00_H_H_Z"] - 91.5) < 0.5
    assert ev["first_station"] == "FDSN:XX_ST01_00_H_H_Z"


def test_rockfall_is_one_event() -> None:
    evs = run({"ST01": 0.0, "ST02": 0.6, "ST03": 1.1}, seconds=240, shape="rockfall")
    assert len(evs) == 1
    ev = detector.to_event("volcano1", evs[0])
    assert 50 < float(ev["duration_s"]) < 80  # the spindle is 70 s; its weakest start and end are under the noise
    assert len(ev["picks"]) == 3  # one per station, the first trigger


def test_two_stations_are_not_enough() -> None:
    assert run({"ST01": 0.0, "ST02": 0.5}) == []


def test_gap_restarts_channel() -> None:
    ch = detector.Channel(RATE)
    x = noise(4000, 3)
    ch.feed(float(T0.timestamp), x)
    assert ch.seen == 4000
    ch.feed(float((T0 + 60).timestamp), x[:100])  # 20 s later than expected
    assert ch.seen == 100
    assert len(ch.feed(float((T0 + 10).timestamp), x[:100])) == 0  # out of order: ignored


def test_aic_refines_an_emergent_onset() -> None:
    """An emergent arrival triggers STA/LTA late; the AIC onset is much nearer the truth."""
    from detector.onset import History, aic_index, refine

    rng = np.random.default_rng(5)
    n = int(60 * RATE)
    x = rng.normal(0, 100, n)
    on = 40.0
    t = np.arange(n) / RATE
    ramp = np.clip((t - on) / 3.0, 0, 1)  # builds up over 3 s
    x += 3000 * ramp * np.sin(2 * np.pi * 6 * t)
    ch = detector.Channel(RATE)
    ratio = np.concatenate([ch.feed(float((T0 + k / RATE).timestamp), x[k : k + 100]) for k in range(0, n, 100)])
    trigger = int(np.argmax(ratio > detector.TRIGGER_ON)) / RATE
    assert trigger - on > 0.3  # STA/LTA is late on a 3 s build-up
    refined = refine(ch.history, float(T0.timestamp) + trigger) - float(T0.timestamp)
    # On a linear build-up the signal clears the noise only ~0.1-0.2 s after it starts: that is the limit.
    assert abs(refined - on) < 0.25
    assert refined < trigger
    # Without the history around the trigger, the trigger is kept.
    assert refine(History(RATE), 123.0) == 123.0
    step = np.concatenate([np.zeros(200), np.ones(100) * 5]) + rng.normal(0, 0.1, 300)
    assert abs(aic_index(step) - 200) <= 2


class FakeLeader:
    def __init__(self, leads: bool) -> None:
        self.leads = leads

    def is_leader(self) -> bool:
        return self.leads

    def add_listener(self, fn: object) -> None:
        pass


class FakeCatalogue:
    def __init__(self) -> None:
        self.posted: list[dict[str, object]] = []
        self.picks: list[dict[str, object]] = []

    def post_picks(self, volcano: str, picks: list[dict[str, object]]) -> list[dict[str, object]]:
        out = [{**p, "id": f"pk{len(self.picks) + i}"} for i, p in enumerate(picks)]
        self.picks += out
        return out

    def post_automatic(self, body: dict[str, object]) -> tuple[str, dict[str, object]]:
        self.posted.append(body)
        return "created", {"id": f"ev{len(self.posted)}"}


def test_two_replicas_post_each_event_once() -> None:
    """Both replicas detect the same event from the same records; only the leader posts it."""
    evs = run({"ST01": 0.0, "ST02": 0.8, "ST03": 1.5})
    again = run({"ST01": 0.0, "ST02": 0.8, "ST03": 1.5})
    catalogue = FakeCatalogue()
    a = detector.post_all(catalogue, "volcano1", evs, FakeLeader(True))  # type: ignore[arg-type]
    b = detector.post_all(catalogue, "volcano1", again, FakeLeader(False))  # type: ignore[arg-type]
    assert (a, b) == (1, 0) and len(catalogue.posted) == 1
    # The event's picks were stored first and are linked by id.
    picks = catalogue.posted[0]["picks"]
    assert isinstance(picks, list) and [p["id"] for p in picks] == [p["id"] for p in catalogue.picks]
    assert all(p["method"] == detector.METHOD for p in catalogue.picks)


def test_lone_triggers_are_stored_as_picks() -> None:
    """A trigger on one station makes no event, but is still written as an unassociated pick."""
    det = detector.Detector(3)
    x = noise(int(120 * RATE), 1)
    burst(x, 60, 4, 8000, 1)
    events = [ev for tr in records("ST01", x) for ev in det.feed(tr)]
    lone = det.take_lone()
    assert events == [] and len(lone) == 1 and abs(lone[0].on - (float(T0.timestamp) + 60)) < 0.5
    catalogue = FakeCatalogue()
    detector.post_all(catalogue, "volcano1", [], FakeLeader(True), lone)  # type: ignore[arg-type]
    assert len(catalogue.picks) == 1 and catalogue.posted == []


def test_volcanoes_route_records_and_follow_settings() -> None:
    dets = detector.VolcanoDetectors()
    on = {"enabled": True, "channel": "HHZ", "min_stations": 2, "trigger_on": 4.0}
    dets.apply(
        {
            "a": {"stations": ["XX.ST01", "XX.ST02"], "detector": on},
            "b": {"stations": ["XX.ST09"], "detector": {"enabled": False}},
        }
    )
    assert dets.select() == "XX_ST01:HHZ,XX_ST02:HHZ"
    assert dets.detectors["a"].tuning.trigger_on == 4.0
    first = dets.detectors["a"]
    tr = Trace(data=np.zeros(100, dtype=np.int32))
    tr.stats.network, tr.stats.station, tr.stats.channel, tr.stats.sampling_rate = "XX", "ST01", "HHZ", RATE
    assert dets.feed(tr) == [] and "FDSN:XX_ST01__H_H_Z" in first.channels
    dets.apply(
        {"a": {"stations": ["XX.ST01", "XX.ST02"], "detector": on}, "b": {"stations": ["XX.ST09"], "detector": on}}
    )
    assert dets.detectors["a"] is first  # unchanged settings keep the filters warm
    assert dets.select() == "XX_ST01:HHZ,XX_ST02:HHZ,XX_ST09:HHZ"
    dets.apply({})
    assert dets.select() == "" and not dets.detectors
