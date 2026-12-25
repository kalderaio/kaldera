"""The daily noise job: incremental days, one read per station-day, empty days after they settle, recompute."""

from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pytest

from forecast.noise import NoiseJob
from forecast.settings import Noise
from forecast.store import MemoryStore

TODAY = date(2026, 11, 20)
TUNE = Noise(volcano="v", enabled=True, pairs=("XX.A-XX.B", "XX.A"), lookback_days=4, stack_days=2)


class Waves:
    """Two stations sharing a noise source, B 1 s behind A; day 3 of B missing."""

    def __init__(self) -> None:
        self.reads: list[tuple[str, date]] = []

    def day(self, station: str, channel: str, day: date) -> tuple[np.ndarray, float] | None:
        self.reads.append((station, day))
        if station == "XX.B" and day == TODAY - timedelta(days=3):
            return None
        rng = np.random.default_rng(day.toordinal())
        fs, n = 20.0, 3 * 3600 * 20
        src = rng.normal(size=n + 40)
        x = src[40:] if station == "XX.A" else src[20 : 20 + n]
        return x + 0.3 * np.random.default_rng(hash(station) % 1000).normal(size=n), fs


def test_incremental_pass() -> None:
    store, waves = MemoryStore(), Waves()
    job = NoiseJob(store, waves, today=lambda: TODAY)
    p = job.run(TUNE, max_days=10)
    assert p.days == 7 and p.empty == 1  # 4 days × 2 pairs, B missing on one (settled) day
    assert len(waves.reads) == 8  # each station read once per day
    assert len(store.ccf_days("v", "XX.A-XX.B", TUNE.signature)) == 4
    rows = store.dvv("v", None, TODAY - timedelta(days=10), TODAY)
    assert {r.pair for r in rows} == {"XX.A-XX.B", "XX.A"}
    assert all(abs(r.dvv) < 0.5 and 0 < r.cc <= 1 and r.err > 0 for r in rows)
    again = job.run(TUNE, max_days=10)
    assert again.days == 0 and again.empty == 0


def test_max_days_and_recompute() -> None:
    from datetime import datetime, timezone

    from forecast.store import Recompute

    store, waves = MemoryStore(), Waves()
    job = NoiseJob(store, waves, today=lambda: TODAY)
    assert job.run(TUNE, max_days=1).days == 2
    job.run(TUNE, max_days=10)
    store.request_recompute(Recompute("v", TODAY - timedelta(days=2), "r", datetime.now(timezone.utc)))
    p = job.run(TUNE, max_days=10)
    assert p.days == 4  # the last two days of both pairs, made again
    assert store.recompute("v") is None


def test_the_platforms_days_keep_gaps_as_nan() -> None:
    pytest.importorskip("obspy")
    from obspy import Stream, Trace, UTCDateTime

    from forecast.noise import PlatformWaveforms

    t0 = UTCDateTime(2026, 11, 20)

    class Client:
        def get_waveforms(self, *a: object) -> Stream:
            head = {"network": "XX", "station": "A", "channel": "HHZ", "sampling_rate": 1.0}
            x = np.full(20000, 500, dtype=np.int32)
            return Stream([Trace(x, header={**head, "starttime": t0 + s}) for s in (100, 30000)])

    got = PlatformWaveforms(Client()).day("XX.A", "HHZ", date(2026, 11, 20))
    assert got is not None
    x, fs = got
    assert fs == 1.0 and len(x) == 86401
    assert np.isnan(x[:100]).all() and np.isnan(x[20100:30000]).all() and np.isnan(x[50000:]).all()
    assert (x[100:20100] == 500).all() and np.isfinite(x).sum() == 40000
