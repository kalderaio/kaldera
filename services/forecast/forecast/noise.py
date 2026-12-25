"""The daily noise job: each complete day of the lookback window that a configured pair lacks is correlated once
and stored; a station's day is read and prepared once for every pair it is in. A pair with new days has its dv/v
series measured again against its reference (the first reference_days days stored, or all of them). A day still
missing data two days after it ended is stored empty, so it is not read again."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Protocol

import numpy as np

from .dvv import correlate_day, decode, encode, moving_stack, preprocess, stretch_many, weaver_error
from .settings import Noise
from .store import CcfDay, DvvRow, Store

LOG = logging.getLogger("forecast.noise")
SETTLE_DAYS = 2


class Waveforms(Protocol):
    """One station's day of one channel."""

    def day(self, station: str, channel: str, day: date) -> tuple[np.ndarray, float] | None:
        """The samples (gaps as NaN) and the sample rate, or None when there is no data."""


class PlatformWaveforms:
    """Reads days through FDSN dataselect with the SDK."""

    def __init__(self, client: Any) -> None:  # noqa: ANN401 (kaldera.Client)
        self.client = client

    def day(self, station: str, channel: str, day: date) -> tuple[np.ndarray, float] | None:
        """The day merged, gaps as NaN."""
        from kaldera import NoDataError, steady

        net, _, sta = station.partition(".")
        start = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)
        try:
            st = self.client.get_waveforms(net, sta, "*", channel, start, start + timedelta(days=1))
        except NoDataError:
            return None
        if not len(st):
            return None
        from obspy import UTCDateTime

        for tr in st:
            tr.data = np.asarray(tr.data, dtype=np.float64)
        steady(st).merge(method=0, fill_value=np.nan)
        tr = st[0]
        tr.trim(UTCDateTime(start), UTCDateTime(start + timedelta(days=1)), pad=True, fill_value=np.nan)
        return np.asarray(tr.data, dtype=np.float64), float(tr.stats.sampling_rate)


@dataclass
class Pass:
    """What one pass did."""

    days: int = 0
    pairs: set[str] = field(default_factory=set)
    empty: int = 0
    seconds: float = 0.0


def auto(pair: str) -> bool:
    """A single station is autocorrelated."""
    return "-" not in pair


class NoiseJob:
    """Correlates and measures the configured pairs."""

    def __init__(self, store: Store, waves: Waveforms, today: Callable[[], date] | None = None) -> None:
        self.store = store
        self.waves = waves
        self.today = today or (lambda: datetime.now(timezone.utc).date())
        self.lock = threading.Lock()
        self.last: dict[str, Pass] = {}

    def run(self, tune: Noise, stop: threading.Event | None = None, max_days: int = 7) -> Pass:
        """One pass over the volcano: at most max_days days correlated, oldest missing first."""
        import time

        t0 = time.monotonic()
        out = Pass()
        with self.lock:
            req = self.store.recompute(tune.volcano)
            if req is not None:
                n = self.store.delete_ccfs(tune.volcano, req.from_day)
                self.store.done_recompute(tune.volcano, req.requested_at)
                LOG.info("%s: %d correlation days dropped from %s to be made again", tune.volcano, n, req.from_day)
            today = self.today()
            days = [today - timedelta(days=k) for k in range(tune.lookback_days, 0, -1)]
            todo: dict[date, list[str]] = {}
            for pair in tune.pairs:
                have = self.store.ccf_days(tune.volcano, pair, tune.signature)
                for d in days:
                    if d not in have:
                        todo.setdefault(d, []).append(pair)
            p = tune.params
            for d in sorted(todo)[:max_days]:
                if stop is not None and stop.is_set():
                    break
                prepared: dict[str, np.ndarray | None] = {}
                for pair in todo[d]:
                    names = pair.split("-")
                    for s in names:
                        if s not in prepared:
                            got = self.waves.day(s, tune.channel, d)
                            prepared[s] = None if got is None else preprocess(got[0], got[1], p)
                    xs = [prepared[s] for s in names]
                    if any(x is None or not len(x) for x in xs):
                        if (today - d).days > SETTLE_DAYS:
                            self.store.put_ccf(tune.volcano, pair, d, tune.signature, CcfDay(d, 0, b""))
                            out.empty += 1
                        continue
                    a = xs[0]
                    b = xs[1] if len(xs) > 1 else None
                    assert a is not None
                    cc, used = correlate_day(a, b, p)
                    self.store.put_ccf(tune.volcano, pair, d, tune.signature, CcfDay(d, used, encode(cc)))
                    out.days += 1
                    out.pairs.add(pair)
            for pair in out.pairs:
                self.measure(tune, pair)
        out.seconds = time.monotonic() - t0
        self.last[tune.volcano] = out
        return out

    def measure(self, tune: Noise, pair: str) -> list[DvvRow]:
        """Measure the pair's whole dv/v series again and store it."""
        today = self.today()
        rows = [
            c
            for c in self.store.ccfs(tune.volcano, pair, tune.signature, today - timedelta(days=3650), today)
            if c.windows
        ]
        if len(rows) < 2:
            self.store.replace_dvv(tune.volcano, pair, [])
            return []
        p = tune.params
        mat = np.stack([decode(c.data) for c in rows])
        ref_rows = mat[: tune.reference_days] if tune.reference_days > 0 else mat
        ref = ref_rows.mean(axis=0)
        stacked = moving_stack(mat, tune.stack_days)
        dvv, coh = stretch_many(ref, stacked, p, auto=auto(pair))
        out = [
            DvvRow(
                pair, c.day, round(float(v) * 100, 5), round(float(cc), 4), round(weaver_error(float(cc), p) * 100, 5)
            )
            for c, v, cc in zip(rows, dvv, coh, strict=False)
        ]
        self.store.replace_dvv(tune.volcano, pair, out)
        return out


def combined(rows: list[DvvRow]) -> list[dict[str, Any]]:
    """The volcano's series: each day's pairs averaged, weighted by 1/err²."""
    by: dict[date, list[DvvRow]] = {}
    for r in rows:
        by.setdefault(r.day, []).append(r)
    out = []
    for d in sorted(by):
        rs = by[d]
        w = np.array([1 / max(r.err, 1e-6) ** 2 for r in rs])
        v = float(np.sum(w * np.array([r.dvv for r in rs])) / w.sum())
        err = float(1 / np.sqrt(w.sum()))
        out.append({"day": d, "dvv": v, "cc": float(np.mean([r.cc for r in rs])), "err": err, "pairs": len(rs)})
    return out
