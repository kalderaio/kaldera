"""Tests of the measurements, with synthetic signals and metadata. No platform needed."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest
from obspy import Inventory, Stream, Trace, UTCDateTime
from obspy.core.inventory import Channel, Network, Site, Station
from obspy.core.inventory.response import InstrumentSensitivity, Response
from scipy.signal import butter, sosfiltfilt

import magnitude

GAIN = 8.0e8  # counts per m/s
T0 = UTCDateTime("2026-11-28T01:00:00")
SID = "FDSN:XX_ST01_00_H_H_Z"


def inventory(response: Response) -> Inventory:
    ch = Channel(
        "HHZ", "00", -7.5, 100.4, 1500, 0, start_date=UTCDateTime(2026, 1, 1), sample_rate=100, response=response
    )
    sta = Station("ST01", -7.5, 100.4, 1500, channels=[ch], site=Site("test"))
    return Inventory(networks=[Network("XX", stations=[sta])], source="test")


def sensitivity_only() -> Inventory:
    return inventory(Response(instrument_sensitivity=InstrumentSensitivity(GAIN, 1.0, "M/S", "COUNTS")))


def full_response() -> Inventory:
    # A flat-velocity sensor: zeros at the origin, poles at 1/120 Hz, normalised at 1 Hz, gain as above.
    w = 2 * math.pi / 120
    resp = Response.from_paz(
        zeros=[0j, 0j],
        poles=[complex(-w * 0.707, w * 0.707), complex(-w * 0.707, -w * 0.707)],
        stage_gain=GAIN,
        input_units="M/S",
        output_units="COUNTS",
        normalization_frequency=1.0,
    )
    return inventory(resp)


def velocity_trace(amp_ms: float, freq: float, onset: float, length: float) -> Trace:
    """Noise-free counts: a burst of velocity amp_ms at freq Hz from onset to onset+length (s after T0-60)."""
    rate = 100.0
    t = np.arange(int(200 * rate)) / rate
    # 2 s raised-cosine ramps, as a real arrival builds up: an abruptly switched sine rings in any filter.
    ramp = np.clip(np.minimum(t - onset, onset + length - t) / 2.0, 0.0, 1.0)
    v = amp_ms * np.sin(2 * np.pi * freq * t) * (0.5 - 0.5 * np.cos(np.pi * ramp))
    tr = Trace(data=(v * GAIN).astype(np.float64))
    tr.stats.network, tr.stats.station, tr.stats.location, tr.stats.channel = "XX", "ST01", "00", "HHZ"
    tr.stats.sampling_rate = rate
    tr.stats.starttime = T0 - 60
    return tr


def test_formulas() -> None:
    assert magnitude.station_magnitude(1.0, 1.4) == pytest.approx(1.4)
    assert magnitude.station_magnitude(10.0, 1.4) == pytest.approx(2.4)
    assert magnitude.energy_joules(1.0) == pytest.approx(10**13.3 * 1e-7)  # about 2 MJ
    assert magnitude.energy_joules(2.0) / magnitude.energy_joules(1.0) == pytest.approx(10**1.5)


@pytest.mark.parametrize(
    ("inv", "method"),
    [(sensitivity_only(), magnitude.METHOD_SENSITIVITY), (full_response(), magnitude.METHOD_RESPONSE)],
)
def test_displacement_amplitude(inv: Inventory, method: str) -> None:
    # 10 µm/s at 5 Hz is 10e-6 / (2π·5) m = 0.318 µm of displacement.
    st = Stream([velocity_trace(1e-5, 5.0, 70, 20)])
    disp, used = magnitude.displacement(st, inv, [0.5, 1, 45, 50], 60)
    assert used == method
    a = magnitude.amax_um(disp[0], T0 + 12, T0 + 28)
    assert a == pytest.approx(1e-5 / (2 * math.pi * 5) * 1e6, rel=0.05)


class FakeClient:
    def __init__(self, inv: Inventory, st: Stream) -> None:
        self.inv, self.st = inv, st

    def get_waveforms(self, net: str, sta: str, loc: str, cha: str, t0: Any, t1: Any) -> Stream:
        return self.st.copy()

    def get_stations(self, **kw: Any) -> Inventory:
        return self.inv


def event(typ: str) -> dict[str, Any]:
    return {
        "id": "e1",
        "version": 3,
        "volcano": "volcano1",
        "time": str(T0 + 10),
        "duration_s": 20.0,
        "type": typ,
        "evaluation_status": "confirmed",
    }


VOLCANO: dict[str, Any] = {
    "id": "volcano1",
    "magnitude": {
        "streams": [SID],
        "types": ["VTA", "VTB"],
        "ml_constant": 1.4,
        "pre_filter": [0.5, 1, 45, 50],
        "water_level": 60,
    },
}


def test_measure() -> None:
    client = FakeClient(sensitivity_only(), Stream([velocity_trace(1e-5, 5.0, 70, 20)]))
    m = magnitude.measure(client, event("VTB"), VOLCANO, {})  # type: ignore[arg-type]
    assert m["based_on_version"] == 3
    (a,) = m["amplitudes"]
    assert a["sid"] == SID and a["unit"] == "um" and a["method"] == magnitude.METHOD_SENSITIVITY
    assert a["value"] == pytest.approx(0.318, rel=0.05)
    assert a["snr"] > 50  # silent before the event
    assert m["magnitude"] == pytest.approx(math.log10(0.318) + 1.4, abs=0.03)
    assert m["energy_j"] == pytest.approx(magnitude.energy_joules(m["magnitude"]))
    # A rockfall gets its amplitude, but no magnitude.
    m = magnitude.measure(client, event("ROCKFALL"), VOLCANO, {})  # type: ignore[arg-type]
    assert m["amplitudes"] and "magnitude" not in m


def test_wanted() -> None:
    ev = event("VTA")
    assert magnitude.wanted("create", ev) and magnitude.wanted("update", ev)
    assert not magnitude.wanted("measure", ev)  # its own writes do not loop
    assert not magnitude.wanted("delete", ev)
    assert not magnitude.wanted("update", {**ev, "evaluation_status": "rejected"})
    located = {
        **ev,
        "preferred_origin_id": "o2",
        "magnitudes": [{"type": "ML", "origin_id": "o1", "evaluation_mode": "automatic"}],
    }
    assert magnitude.wanted("locate", located) and magnitude.wanted("prefer", located)
    measured = {**located, "magnitudes": [{"type": "ML", "origin_id": "o2", "evaluation_mode": "automatic"}]}
    assert not magnitude.wanted("locate", measured)
    analyst_only = {**located, "magnitudes": [{"type": "ML", "origin_id": "o2", "evaluation_mode": "manual"}]}
    assert magnitude.wanted("locate", analyst_only)  # the analyst's value stays; the application measures too
    assert not magnitude.wanted("locate", {**ev, "preferred_origin_id": ""})
    # Measured when created, before any origin: the first location measures again on it; the origin-less set stays.
    before_origin = {
        **ev,
        "preferred_origin_id": "o1",
        "magnitudes": [{"type": "ML", "origin_id": "", "evaluation_mode": "automatic"}],
        "amplitudes": [{"sid": "FDSN:XX_ST01_00_H_H_Z", "origin_id": "", "evaluation_mode": "automatic"}],
    }
    assert magnitude.wanted("locate", before_origin)


def coda_trace(decay_s: float, amp: float = 1000.0, seed: int = 0, at: float = 0.0) -> Trace:
    """Counts: unit-RMS 1-20 Hz noise, and from T0 + at a coda of RMS amp·exp(-t/decay_s) after a 0.5 s rise."""
    rate = 100.0
    rng = np.random.default_rng(seed)
    t = np.arange(int(400 * rate)) / rate - 60
    sos = butter(4, [1, 20], btype="bandpass", fs=rate, output="sos")

    def unit() -> np.ndarray:
        x = sosfiltfilt(sos, rng.standard_normal(t.size))
        return np.asarray(x / x.std())

    t = t - at
    env = np.where(t < 0, 0.0, np.minimum(t / 0.5, 1.0) * amp * np.exp(-np.maximum(t, 0) / decay_s))
    tr = Trace(data=unit() + env * unit())
    tr.stats.network, tr.stats.station, tr.stats.location, tr.stats.channel = "XX", "ST01", "00", "HHZ"
    tr.stats.sampling_rate = rate
    tr.stats.starttime = T0 - 60
    return tr


def test_coda_duration() -> None:
    # The envelope sqrt(1000² e^(-2t/T) + 1) falls below 2 (k = 2, noise RMS 1) at t = T·ln(1000/√3).
    s = magnitude.MdSettings()
    for decay in (3.0, 8.0):
        tau = magnitude.coda_duration(coda_trace(decay), T0, s)
        assert tau == pytest.approx(decay * math.log(1000 / math.sqrt(3)), abs=1.5)
    assert magnitude.coda_duration(coda_trace(80.0), T0, s) is None  # longer than max_s
    assert magnitude.coda_duration(coda_trace(5.0, amp=0.0), T0, s) is None  # nothing above the noise
    later = coda_trace(5.0, at=60.0)  # another event after this one's end is not its coda
    assert magnitude.coda_duration(later, T0, s, T0 + 10) is None
    tau = magnitude.coda_duration(later, T0 + 60, s, T0 + 70)
    assert tau == pytest.approx(5.0 * math.log(1000 / math.sqrt(3)), abs=1.5)


def test_duration_magnitude() -> None:
    assert magnitude.duration_magnitude(10.0, 0.0, -0.87, 2.0, 0.0035) == pytest.approx(1.13)
    assert magnitude.duration_magnitude(100.0, 20.0, -0.87, 2.0, 0.0035) == pytest.approx(3.2)
    assert magnitude.md_settings({}).calibrated is False
    assert magnitude.md_settings({"md": {"a": -1.0, "band": [2, 15]}}).band == (2.0, 15.0)
    with pytest.raises(ValueError):
        magnitude.md_settings({"md": {"q": 1}})


def test_measure_md_median_and_order() -> None:
    sids = [SID, "FDSN:XX_ST02_00_H_H_Z", "FDSN:XX_ST03_00_H_H_Z"]
    client = FakeClient(sensitivity_only(), Stream([coda_trace(5.0)]))
    settings = {**VOLCANO["magnitude"], "streams": sids}
    volcano = {"id": "volcano1", "magnitude": settings}
    ev = {**event("VTA"), "time": str(T0)}
    m = magnitude.measure(client, ev, volcano, {})  # type: ignore[arg-type]
    by = {x["type"]: x for x in m["magnitudes"]}
    tau = 5.0 * math.log(1000 / math.sqrt(3))
    assert by["Md"]["value"] == pytest.approx(-0.87 + 2 * math.log10(tau), abs=0.05)
    assert by["Md"]["station_count"] == 3 and by["Md"]["uncertainty"] == 0 and by["Md"]["method"] == magnitude.METHOD_MD
    assert by["ML"]["station_count"] == 3
    assert m["magnitude_type"] == "ML" and m["magnitude"] == by["ML"]["value"]
    settings["order"] = ["Md", "ML"]
    m = magnitude.measure(client, ev, volcano, {})  # type: ignore[arg-type]
    assert m["magnitude_type"] == "Md" and m["energy_j"] == pytest.approx(magnitude.energy_joules(m["magnitude"]))


def test_onset_and_spread() -> None:
    ev = {
        "time": str(T0),
        "picks": [
            {"sid": SID, "phase": "P", "time": str(T0 + 2)},
            {"sid": "FDSN:B", "phase": "P", "time": str(T0 + 1)},
        ],
    }
    assert magnitude.onset(ev, SID) == T0 + 2
    assert magnitude.onset(ev, "FDSN:C") == T0 + 1
    assert magnitude.onset({"time": str(T0)}, SID) == T0
    assert magnitude.spread([1.0]) is None
    assert magnitude.spread([1.0, 1.2, 1.1]) == pytest.approx(1.4826 * 0.1, abs=1e-3)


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


def test_follows_main_and_catalogues_that_turn_measuring_on() -> None:
    client = CatalogueClient("measure")
    app = magnitude.App(client)  # type: ignore[arg-type]
    app.volcanoes = {"volcano1": VOLCANO}
    app.catalogues.refresh()
    done: list[str] = []

    def process(ev: dict[str, Any]) -> bool:
        done.append(ev["id"])
        return True

    app.process = process  # type: ignore[method-assign]
    for i, cat in enumerate(["main", "study", "other"]):
        app.on_change("create", {**event("VTA"), "id": f"e{i}", "catalogue": cat})
    assert done == ["e0", "e1"]
    app.refresh = lambda: None  # type: ignore[method-assign]
    app.catch_up(T0.datetime, (T0 + 60).datetime)
    assert client.listed == ["main", "study"]


class ListingClient(CatalogueClient):
    def __init__(self, events: list[dict[str, Any]]) -> None:
        super().__init__("measure")
        self.events = events

    def list_events(self, vid: str, start: Any, end: Any, catalogue: str = "main") -> list[dict[str, Any]]:
        return self.events if catalogue == "main" else []


def test_catch_up_goes_past_an_event_that_fails() -> None:
    evs = [{**event("VTA"), "id": f"e{i}", "measured_at": None} for i in range(3)]
    app = magnitude.App(ListingClient(evs))  # type: ignore[arg-type]
    app.volcanoes = {"volcano1": VOLCANO}
    app.refresh = lambda: None  # type: ignore[method-assign]
    app.catalogues.refresh()
    done: list[str] = []

    def process(ev: dict[str, Any]) -> bool:
        if ev["id"] == "e0":
            raise ValueError("bad response")
        done.append(ev["id"])
        return True

    app.process = process  # type: ignore[method-assign]
    app.catch_up(T0.datetime, (T0 + 60).datetime)
    assert done == ["e1", "e2"]


def test_alerts_and_levels_on_the_stream_are_not_events() -> None:
    assert not magnitude.follower.wanted("alert", {"id": "a1", "state": "open"})
    assert not magnitude.follower.wanted("level", {"volcano": "volcano1", "level": 2})
    assert magnitude.follower.wanted("create", event("VTA"))


def test_distance_correction() -> None:
    settings = {**VOLCANO["magnitude"], "ml_distance": {"a": 1.11, "b": 0.00189}}
    volcano = {**VOLCANO, "magnitude": settings, "location": {"summit": {"lat": -7.5, "lon": 100.4}}}
    client = FakeClient(sensitivity_only(), Stream([velocity_trace(1e-5, 5.0, 70, 20)]))

    def ml(ev: dict[str, Any], v: dict[str, Any]) -> dict[str, Any]:
        return magnitude.measure(client, ev, v, {})  # type: ignore[arg-type]

    plain = ml(event("VTB"), VOLCANO)
    assert plain["amplitudes"][0]["station_magnitude"] == plain["magnitude"]
    # Under the station, which is at 1500 m.
    located = {**event("VTB"), "origin": {"latitude": -7.5, "longitude": 100.4, "depth_km": 8.5}}
    m = ml(located, volcano)
    assert m["magnitude_method"] == magnitude.METHOD_ML_DISTANCE
    assert m["magnitude"] == pytest.approx(plain["magnitude"] + 1.11 + 0.0189, abs=0.002)
    assert m["amplitudes"][0]["value"] == plain["amplitudes"][0]["value"]
    # Without an origin: under the summit, 1 km deep as its elevation is not set.
    m = ml(event("VTB"), volcano)
    assert m["magnitude"] == pytest.approx(plain["magnitude"] + magnitude.distance_term(2.5, 1.11, 0.00189), abs=0.002)
    m = ml(event("VTB"), {**volcano, "location": {}})
    assert m["magnitude_type"] == "Md" and [x["type"] for x in m["magnitudes"]] == ["Md"]
    assert m["amplitudes"] and "station_magnitude" not in m["amplitudes"][0]


def test_smooth_rounded_peaks_are_not_clipped() -> None:
    t = np.arange(2000) / 100
    assert not magnitude.clipped(np.round(150 * np.sin(2 * np.pi * 1.3 * t)))
    assert magnitude.clipped(np.clip(np.round(3000 * np.sin(2 * np.pi * 1.3 * t)), -2048, 2047))
