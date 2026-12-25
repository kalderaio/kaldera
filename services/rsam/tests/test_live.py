"""Live mode with two replicas: only the leader computes, and a takeover resumes; volcanoes follow their settings."""

from __future__ import annotations

from typing import Any

import pytest

from rsam import live as live_mod


class StopLoopError(Exception):
    pass


class Switch:
    def __init__(self, leads: bool) -> None:
        self.leads = leads

    def is_leader(self) -> bool:
        return self.leads

    def add_listener(self, fn: Any) -> None:
        pass


VOLCANOES: dict[str, dict[str, Any]] = {
    "v1": {"stations": ["XX.ST01"], "rsam": {"enabled": True, "input_channel": "HHZ", "lag_s": 120}},
    "v2": {"stations": ["XX.ST09"], "rsam": {"enabled": False}},
}


def test_only_the_leader_computes(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    monkeypatch.setenv("RSAM_HTTP", "127.0.0.1:0")
    windows: list[tuple[str, Any, Any, str, Any]] = []
    who = ["a"]

    def compute(_c: Any, start: Any, end: Any, ch: str, stations: Any) -> int:
        windows.append((who[0], start, end, ch, stations))
        return 0

    monkeypatch.setattr(live_mod, "compute", compute)
    a, b = Switch(True), Switch(False)
    volcanoes = dict(VOLCANOES)

    def run(name: str, leader: Switch, rounds: int) -> None:
        n = [0]

        def sleep(_s: float) -> None:
            n[0] += 1
            if n[0] >= rounds:
                raise StopLoopError

        who[0] = name
        with pytest.raises(StopLoopError):
            live_mod.live(None, lambda: volcanoes, str(tmp_path / f"{name}.json"), leader, sleep)  # type: ignore[arg-type]

    run("a", a, 3)
    run("b", b, 3)
    assert {w[0] for w in windows} == {"a"} and len(windows) == 1  # the follower computed nothing; v2 is off
    assert windows[0][3] == "HHZ" and windows[0][4] == frozenset({"XX.ST01"})
    assert live_mod.LAST_OK[0] > 0
    a.leads, b.leads = False, True
    run("b", b, 2)
    assert windows[-1][0] == "b" and windows[-1][2] - windows[-1][1] > 3500  # b resumes from the last hour
    volcanoes["v2"] = {"stations": ["XX.ST09"], "rsam": {"enabled": True, "input_channel": "EHZ", "lag_s": 60}}
    run("b", b, 2)
    assert windows[-1][3] == "EHZ" and windows[-1][4] == frozenset({"XX.ST09"})  # turned on: no restart needed
