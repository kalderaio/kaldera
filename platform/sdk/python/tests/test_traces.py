"""Rates that drift, and a station's channel."""

from __future__ import annotations

from dataclasses import dataclass, field

from kaldera import channel_codes, first_channel, same_rate, steady


@dataclass
class Stats:
    sampling_rate: float


@dataclass
class FakeTrace:
    id: str
    rate: float
    stats: Stats = field(init=False)

    def __post_init__(self) -> None:
        self.stats = Stats(self.rate)


def rates(*pairs: tuple[str, float]) -> list[float]:
    return [tr.stats.sampling_rate for tr in steady([FakeTrace(i, r) for i, r in pairs])]


def test_steady_joins_only_what_drift_explains() -> None:
    assert rates(("a", 99.9995), ("a", 100.0), ("a", 99.99904)) == [100.0] * 3
    assert rates(("a", 99.9995), ("a", 99.9995)) == [99.9995] * 2  # one rate: untouched
    assert rates(("a", 100.0), ("a", 50.0)) == [100.0, 50.0]  # really different
    assert rates(("a", 99.9995), ("b", 100.0)) == [99.9995, 100.0]  # different channels
    assert rates(("a", 62.5), ("a", 62.4999)) == [62.5, 62.5]
    assert rates(("a", 1 / 60), ("a", 1 / 60.001)) == [1 / 60, 1 / 60]


def test_same_rate() -> None:
    assert same_rate(100.0, 99.9995) and not same_rate(100.0, 99.0)


def test_first_channel_follows_the_settings_order() -> None:
    assert channel_codes("HHZ, EHZ,") == ("HHZ", "EHZ")
    assert first_channel("HHZ,EHZ", {"EHZ", "HHZ"}) == "HHZ"
    assert first_channel("HHZ,EHZ", ["EHZ"]) == "EHZ"
    assert first_channel("HHZ", ["BHZ"]) is None
