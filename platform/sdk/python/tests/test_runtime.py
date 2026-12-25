"""Tests of kaldera.runtime with fakes: the health server, archive replay, catalogue following, SeedLink selection."""

from __future__ import annotations

import itertools
import json
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

from kaldera import Event, runtime


def status(url: str) -> int:
    try:
        with urllib.request.urlopen(url, timeout=5) as r:
            return int(r.status)
    except urllib.error.HTTPError as e:
        return e.code


def test_health_server() -> None:
    ready = [False]
    srv = runtime.serve_health("127.0.0.1:0", lambda: ready[0])
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        assert status(base + "/healthz") == 200
        assert status(base + "/readyz") == 503
        ready[0] = True
        assert status(base + "/readyz") == 200
        assert status(base + "/other") == 404
    finally:
        srv.shutdown()


def test_health_server_version(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KALDERA_RELEASE", "1.4.2")
    monkeypatch.setenv("KALDERA_COMMIT", "abc123")
    monkeypatch.setenv("KALDERA_INPUTS", "sha256:def")
    srv = runtime.serve_health("127.0.0.1:0", lambda: True)
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        with urllib.request.urlopen(base + "/version", timeout=5) as r:
            assert json.loads(r.read()) == {"release": "1.4.2", "commit": "abc123", "inputs": "sha256:def"}
        with urllib.request.urlopen(base + "/readyz", timeout=5) as r:
            assert r.headers["Kaldera-Release"] == "1.4.2"
    finally:
        srv.shutdown()


class FakeHealth:
    def __init__(self, fail: int) -> None:
        self.fail, self.beats = fail, list[dict[str, Any]]()

    def report_heartbeat(self, instance: str, started_at: datetime, build: dict[str, str]) -> None:
        if self.fail:
            self.fail -= 1
            raise OSError("connection refused")
        self.beats.append({"instance": instance, "started_at": started_at, **build})


def test_report_to_health_keeps_trying(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("POD_NAME", "rsam-7c9f")
    monkeypatch.setenv("KALDERA_RELEASE", "1.4.2")
    monkeypatch.setenv("KALDERA_COMMIT", "abc123")
    health = FakeHealth(fail=2)
    stop = threading.Event()
    t = runtime.report_to_health(health, interval_s=0.01, stop=stop)  # type: ignore[arg-type]
    deadline = time.monotonic() + 5
    while len(health.beats) < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    stop.set()
    t.join(5)
    assert len(health.beats) >= 2, "health being down must not stop the heartbeat"
    first = health.beats[0]
    assert first["instance"] == "rsam-7c9f" and first["release"] == "1.4.2" and first["commit"] == "abc123"
    assert health.beats[1]["started_at"] == first["started_at"]


class StopLoopError(Exception):
    pass


class FakeCatalogue:
    def __init__(self) -> None:
        self.rounds = 0
        self.catalogues: list[str] = []

    def event_changes(self, catalogue: str = "main") -> Iterator[tuple[str, Event]]:
        self.rounds += 1
        self.catalogues.append(catalogue)
        yield "create", {"id": f"e{self.rounds}"}
        raise OSError("connection lost")


def test_follow_catalogue_backfills_then_reconnects(monkeypatch: pytest.MonkeyPatch) -> None:
    sleeps = [0]

    def sleep(_s: float) -> None:
        sleeps[0] += 1
        if sleeps[0] == 2:
            raise StopLoopError

    monkeypatch.setattr("kaldera.runtime.time.sleep", sleep)
    windows: list[float] = []
    seen: list[str] = []
    connected: list[bool] = []

    def backfill(start: datetime, end: datetime) -> None:
        windows.append((end - start).total_seconds() / 3600)

    fake = FakeCatalogue()
    with pytest.raises(StopLoopError):
        runtime.follow_catalogue(
            fake,  # type: ignore[arg-type]
            lambda action, ev: seen.append(f"{action}:{ev['id']}"),
            backfill,
            backfill_hours=24,
            on_connected=connected.append,
            catalogue="*",
        )
    assert fake.catalogues == ["*", "*"]
    assert windows == [25.0, 2.0]  # 24 h (plus an hour ahead) at first, the last hour after a disconnection
    assert seen == ["create:e1", "create:e2"]
    assert connected == [True, False, True, False]


def test_replay_records_in_time_order() -> None:
    obspy = pytest.importorskip("obspy")
    import numpy as np

    class FakeArchive:
        def get_waveforms(self, net: str, sta: str, loc: str, cha: str, t0: Any, t1: Any) -> Any:
            st = obspy.Stream()
            for code in ("ST02", "ST01"):
                tr = obspy.Trace(data=np.arange(int((t1 - t0 + 1) * 100), dtype=np.int32))
                tr.stats.network, tr.stats.station, tr.stats.channel = "XX", code, "HHZ"
                tr.stats.sampling_rate = 100.0
                tr.stats.starttime = t0  # whole records, a second past the window, as dataselect returns them
                st += tr
            return st

    recs = list(runtime.replay_records(FakeArchive(), "2026-11-28T00:00:00", "2026-11-28T00:02:00", "HHZ"))  # type: ignore[arg-type]
    assert len(recs) == 2 * 120  # one-second records for two stations over two minutes
    assert [r.stats.station for r in recs[:4]] == ["ST01", "ST02", "ST01", "ST02"]
    assert all(r.stats.npts == 100 for r in recs)
    starts = [float(r.stats.starttime.timestamp) for r in recs if r.stats.station == "ST01"]
    assert all(b - a == pytest.approx(1.0) for a, b in itertools.pairwise(starts))  # contiguous, never overlapping


def test_seedlink_select() -> None:
    class Sta:
        def __init__(self, code: str) -> None:
            self.code = code

    class Net(list[Sta]):
        code = "XX"

    class FakeClient:
        def get_stations(self, **kw: Any) -> list[Net]:
            assert kw == {"level": "channel", "channel": "HHZ"}
            return [Net([Sta("ST02"), Sta("ST01"), Sta("ST01")])]

    assert runtime.seedlink_select(FakeClient(), "HHZ") == "XX_ST01:HHZ,XX_ST02:HHZ"  # type: ignore[arg-type]


def test_sdk_imports_without_obspy() -> None:
    """The SDK, runtime included, imports with the standard library only; ObsPy is loaded by the functions using it."""
    code = "import sys, kaldera, kaldera.runtime; assert 'obspy' not in sys.modules, 'obspy imported'"
    subprocess.run([sys.executable, "-c", code], check=True, cwd=str(Path(__file__).parents[1]))


class FakeCatalogues:
    def __init__(self) -> None:
        self.calls = 0
        self.cats: list[dict[str, Any]] = [{"id": "main", "settings": {"automatic": []}}]

    def catalogues(self) -> list[dict[str, Any]]:
        self.calls += 1
        return self.cats


def test_automatic_catalogues() -> None:
    fake = FakeCatalogues()
    cats = runtime.AutomaticCatalogues(fake, "measure", max_age_s=0)  # type: ignore[arg-type]
    assert cats.refresh() == ["main"]
    assert cats.follows({"id": "a"}) and cats.follows({"id": "b", "catalogue": "main"})
    assert not cats.follows({"id": "c", "catalogue": "study"})
    fake.cats = [
        *fake.cats,
        {"id": "study", "settings": {"automatic": ["measure"]}},
        {"id": "old", "settings": {"automatic": ["measure"]}, "archived_at": "2026-11-01T00:00:00Z"},
        {"id": "other", "settings": {"automatic": ["locate"]}},
    ]
    assert cats.follows({"id": "c", "catalogue": "study"})  # turned on since: the unknown catalogue refreshes
    assert cats.ids == ["main", "study"]
    assert not cats.follows({"id": "d", "catalogue": "other"})
