"""Tests of the detector with synthetic signals. No platform needed."""

from __future__ import annotations

import itertools
from typing import Any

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
        self.separate: list[bool] = []

    def post_picks(self, volcano: str, picks: list[dict[str, object]]) -> list[dict[str, object]]:
        out = [{**p, "id": f"pk{len(self.picks) + i}"} for i, p in enumerate(picks)]
        self.picks += out
        return out

    def post_automatic(self, body: dict[str, object], separate: bool = False) -> tuple[str, dict[str, object]]:
        self.posted.append(body)
        self.separate.append(separate)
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


def test_a_drifting_rate_does_not_restart_the_channel() -> None:
    """Older digitizers report 99.9995 Hz in one record and 100 Hz in the next."""
    det = detector.Detector(min_stations=1)
    for k, tr in enumerate(records("ST01", noise(6000, 4))):
        tr.stats.sampling_rate = 100.0 if k % 2 else 99.9995
        det.feed(tr)
    (channel,) = det.channels.values()
    assert channel.seen == 6000


def two_bursts(merge_s: float) -> int:
    det = detector.Detector(3, detector.Tuning(merge_s=merge_s))
    streams = []
    for k, sta in enumerate(("ST01", "ST02", "ST03")):
        x = noise(18000, k + 20)
        burst(x, 80, 8, 20000, k)
        burst(x, 95, 8, 20000, k)
        streams.append(records(sta, x))
    return len([ev for i in range(len(streams[0])) for recs in streams for ev in det.feed(recs[i])])


def test_merge_s_separates_a_swarms_events() -> None:
    assert two_bursts(15.0) == 1
    assert two_bursts(2.0) == 2


def swarm(split_ratio: float) -> list[dict[str, Any]]:
    """Three events of growing size, each starting in the coda of the one before; ST04 is 4 s farther away."""
    det = detector.Detector(3, detector.Tuning(split_ratio=split_ratio))
    streams = []
    for k, (sta, delay) in enumerate({"ST01": 0.0, "ST02": 0.4, "ST03": 0.9, "ST04": 4.0}.items()):
        x = noise(18000, k + 40)
        for at, amp in ((80.0, 3000.0), (92.0, 9000.0), (103.0, 27000.0)):
            burst(x, at + delay, 40, amp, k)
        streams.append(records(sta, x))
    return [ev for i in range(len(streams[0])) for recs in streams for ev in det.feed(recs[i])]


def test_split_ratio_separates_events_that_overlap() -> None:
    assert len(swarm(0.0)) == 1
    evs = swarm(5.0)
    starts = [ev["time"] - T0.timestamp for ev in evs]
    assert np.allclose(starts, [80, 92, 103], atol=0.5)
    for a, b in itertools.pairwise(evs):  # each ends where the next begins
        assert a["time"] + a["duration"] <= b["time"] + 0.5
    for ev, at in zip(evs, (80, 92, 103), strict=True):
        picks = {t.station[-4:]: t.on - T0.timestamp - at for t in ev["triggers"]}
        assert set(picks) == {"ST01", "ST02", "ST03", "ST04"} and abs(picks["ST04"] - 4.0) < 0.5


def test_a_burst_is_posted_as_a_separate_event() -> None:
    catalogue = FakeCatalogue()
    detector.post_all(catalogue, "volcano1", swarm(5.0), FakeLeader(True))  # type: ignore[arg-type]
    detector.post_all(catalogue, "volcano1", swarm(0.0), FakeLeader(True))  # type: ignore[arg-type]
    assert catalogue.separate == [True, True, True, False]


def test_bursts_do_not_depend_on_the_record_length() -> None:
    x = noise(12000, 7)
    burst(x, 60, 40, 3000, 1)
    burst(x, 72, 40, 9000, 1)

    def bursts(size: int) -> np.ndarray:
        ch = detector.Channel(RATE, detector.Tuning(split_ratio=5.0))
        ch.mean = 5000.0  # else each size measures its own offset
        out = []
        for k in range(0, len(x), size):
            ch.feed(float((T0 + k / RATE).timestamp), x[k : k + size])
            out.append(ch.bursts)
        return np.concatenate(out)

    whole = bursts(12000)
    assert whole[6000:6100].any() and whole[7200:7300].any() and not whole[6500:7200].any()
    assert np.array_equal(whole, bursts(100)) and np.array_equal(whole, bursts(37))


def test_sudden_onsets_are_earthquakes_and_not_rockfalls() -> None:
    def onsets(x: np.ndarray, size: int) -> list[float]:
        ch = detector.Channel(RATE)  # split_ratio is off: the watch looks all the same
        ch.mean = 5000.0
        out: list[float] = []
        for k in range(0, len(x), size):
            ch.feed(float((T0 + k / RATE).timestamp), x[k : k + size])
            out += ch.onsets
        return out

    quakes = noise(15000, 3)
    burst(quakes, 60, 40, 3000, 1)
    burst(quakes, 72, 40, 9000, 1)  # in the first one's coda
    found = onsets(quakes, 412)
    assert np.allclose(np.array(found) - T0.timestamp, [60, 72], atol=0.5)
    assert np.allclose(found, onsets(quakes, 100))
    slow = noise(15000, 4)
    rockfall(slow, 60, 70, 3000, 5)
    assert onsets(slow, 412) == []


def watched(gap_s: float, hours: float, stations: int = 3, start: float = 0.0) -> detector.SwarmWatch:
    w = detector.SwarmWatch(3)
    feed_watch(w, gap_s, hours, stations, start)
    return w


def feed_watch(w: detector.SwarmWatch, gap_s: float, hours: float, stations: int, start: float) -> None:
    """An onset every gap_s on so many stations, 0.5 s apart, in records of 10 s."""
    for now in np.arange(start + 10, start + hours * 3600 + 1, 10.0):
        for k in range(stations):
            w.add(
                f"XX.ST{k}", [float(t) for t in np.arange(now - 10, now) + 0.5 * k if (t - 0.5 * k) % gap_s == 0], now
            )


def test_a_swarm_is_noticed_and_its_end() -> None:
    assert watched(120, 1).swarm(False) is True  # 30 an hour
    assert watched(120, 1).swarm(True) is False  # separated already
    assert watched(120, 1.1, stations=2).swarm(False) is False  # not shared by enough stations
    assert watched(240, 1.1).swarm(False) is None  # 15 an hour: as it was
    quiet = watched(1200, 0.5)
    assert quiet.swarm(False) is None  # half an hour after a restart says nothing yet
    feed_watch(quiet, 1200, 1, 3, 1800)
    assert quiet.swarm(False) is False

    w = watched(120, 2)
    feed_watch(w, 1200, 23, 3, 7200)
    assert not w.over(True)  # the swarm is still within the day
    feed_watch(w, 1200, 3, 3, 25 * 3600)
    assert w.over(True) and not w.over(False)


class FakeSignals:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []
        self.away = False

    def signal(self, body: dict[str, Any]) -> dict[str, Any] | None:
        if self.away:
            raise OSError("away")
        self.sent.append((body["key"], body["state"]))
        return None


def test_notices_are_sent_when_they_change() -> None:
    def settings(split: float, enabled: bool = True) -> dict[str, dict[str, Any]]:
        d = {"enabled": enabled, "split_ratio": split}
        return {"v": {"display_name": "Volcano 1", "stations": ["XX.A", "XX.B", "XX.C"], "detector": d}}

    dets = detector.VolcanoDetectors()
    now = settings(0)
    dets.apply(now)
    feed_watch(dets.watches["v"][1], 120, 1, 3, 0)
    signals, leader = FakeSignals(), FakeLeader(True)
    n = detector.Notifier(signals, lambda: dets.notices(now), leader.is_leader)
    swarm, over = "detector.swarm:v", "detector.swarm-over:v"
    signals.away = True
    n.send(0)
    signals.away = False
    n.send(30)
    n.send(60)
    assert signals.sent == [(swarm, "raise"), (over, "clear")]
    n.send(700)
    assert signals.sent[2:] == [(swarm, "raise")]  # still seen
    raised = dets.notices(now)[0]
    assert raised["severity"] == "low" and raised["source_ref"] == "/settings/volcanoes?volcano=v"
    assert raised["title"].startswith("Volcano 1: ") and raised["detail"].startswith("29 sudden onsets")

    now = settings(5)  # someone follows the advice; the watch goes on
    dets.apply(now)
    assert dets.watches["v"][1].last_hour() == 29
    n.send(730)
    assert signals.sent[3:] == [(swarm, "clear")]
    now = settings(0, enabled=False)
    dets.apply(now)
    assert [b["state"] for b in dets.notices(now)] == ["clear", "clear"]


def mixed(channel: str) -> detector.VolcanoDetectors:
    dets = detector.VolcanoDetectors()
    dets.apply({"v1": {"stations": ["XX.ST01", "XX.ST02"], "detector": {"enabled": True, "channel": channel}}})
    return dets


def record(sta: str, cha: str, at: float) -> Trace:
    tr = Trace(np.zeros(100, dtype=np.int32))
    tr.stats.network, tr.stats.station, tr.stats.channel = "XX", sta, cha
    tr.stats.sampling_rate, tr.stats.starttime = RATE, T0 + at
    return tr


def test_mixed_sensors_use_one_channel_per_station() -> None:
    dets = mixed("HHZ,EHZ")
    assert dets.select() == "XX_ST01:EHZ,XX_ST01:HHZ,XX_ST02:EHZ,XX_ST02:HHZ"
    for t in range(10):
        dets.feed(record("ST01", "HHZ", t))
        dets.feed(record("ST01", "EHZ", t))
        dets.feed(record("ST02", "EHZ", t))
    seen = {sid: ch.seen for sid, ch in dets.detectors["v1"].channels.items()}
    assert seen == {"FDSN:XX_ST01__H_H_Z": 1000, "FDSN:XX_ST02__E_H_Z": 1000}
    for t in range(10, 100):  # the broadband falls silent: the short-period takes over
        dets.feed(record("ST01", "EHZ", t))
    assert "FDSN:XX_ST01__E_H_Z" in dets.detectors["v1"].channels


def test_a_stations_channels_count_once() -> None:
    net = detector.Network(min_stations=2)
    for sid in ("FDSN:XX_ST01__H_H_Z", "FDSN:XX_ST01__E_H_Z"):
        net.recent.append(detector.Trigger(sid, 100.0, 105.0))
    assert net.collect(200.0) == []
