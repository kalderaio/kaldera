"""The arrays document: defaults, rules, uniqueness across volcanoes, versions and the seed."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from synth import ELEMENTS, doc

from infrasound.settings import (
    KIND,
    Conflict,
    Invalid,
    MemorySettings,
    check_unique,
    configs,
    diff,
    parse,
    seed,
    validate,
)


def test_defaults_and_parse() -> None:
    c = parse("volcano1-like", {"arrays": [{"id": "A", "elements": ELEMENTS[:3]}]})
    a = c.arrays[0]
    assert a.channel == "BDF" and a.name == "A" and a.seismic == "" and len(a.elements) == 3
    assert c.processing.band_hz == (0.5, 5.0) and c.criteria.velocity_m_s == (280.0, 450.0)
    assert c.alarm.window_min == 30 and c.vent is None
    assert a.elements[0].sid == "XX.IS01." and a.elements[0].lon == ELEMENTS[0]["lon"]
    assert validate("v", doc()) == json.loads(json.dumps(doc(), sort_keys=True))


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"arrays": []}, "at least one array"),
        ({"arrays": [{"id": "A", "elements": ELEMENTS[:2]}]}, "3 to 30 elements"),
        ({"arrays": [{"id": "A b", "elements": ELEMENTS}]}, ".id"),
        ({"arrays": [{"id": "A", "channel": "bdf", "elements": ELEMENTS}]}, "channel"),
        ({"arrays": [{"id": "A", "seismic": "ST01", "elements": ELEMENTS}]}, "seismic"),
        ({"arrays": [{"id": "A", "elements": [*ELEMENTS[:2], ELEMENTS[0]]}]}, "each station and location once"),
        ({"arrays": [{"id": "A", "elements": [{"station": "XX.A", "lon": 200, "lat": 0}, *ELEMENTS[:2]]}]}, "range"),
        ({"arrays": [{"id": "A", "elements": [{"station": "XX.A", "lon": 1}, *ELEMENTS[:2]]}]}, "together"),
        ({"processing": {"step_s": 60, "window_s": 30}}, "step_s"),
        ({"processing": {"band_hz": [0.01, 1], "window_s": 30}}, "low corner"),
        ({"detection": {"degassing_min_s": 20, "explosion_max_s": 30}}, "degassing_min_s"),
        ({"detection": {"min_correlation": 2}}, "min_correlation"),
        ({"alarm": {"watch_reduced_pa": 10, "warning_reduced_pa": 5}}, "warning_reduced_pa"),
        ({"vent": {"lon": 1}}, "together"),
        ({"colour": "red"}, "unknown fields"),
    ],
)
def test_rules(change: dict[str, Any], message: str) -> None:
    with pytest.raises(Invalid, match=message):
        parse("v", doc(**change))


def test_scope_and_uniqueness() -> None:
    with pytest.raises(Invalid, match="volcano id"):
        parse("Not A Volcano", doc())
    with pytest.raises(Invalid, match="already belong to other"):
        check_unique("v", doc(), {"other": doc(), "v": doc()})
    check_unique("v", doc(), {"v": doc()})


def test_versions_conflicts_and_diff() -> None:
    s = MemorySettings()
    e = s.write([("v", 0, doc())], "a@example.org", "first")[0]
    assert e.version == 1 and e.out()["updated_by"] == "a@example.org"
    with pytest.raises(Conflict):
        s.write([("v", 0, doc())], "b@example.org", "")
    changed = doc(alarm={"window_min": 60})
    s.write([("v", 1, changed)], "b@example.org", "longer window")
    assert [h.version for h in s.history("v")] == [2, 1]
    assert configs(s)["v"].alarm.window_min == 60
    assert {"path": "alarm.window_min", "old": 30, "new": 60} in diff(doc(), changed)
    s.write([("v", 2, None)], "b@example.org", "removed")
    assert s.current() == {}


def test_seed_writes_once(tmp_path: Path) -> None:
    f = tmp_path / "seed.json"
    f.write_text(json.dumps({"kind": KIND, "scopes": {"v": doc()}}))
    s = MemorySettings()
    assert seed(s, f) and not seed(s, f)
    assert list(s.current()) == ["v"]
    f.write_text(json.dumps({"kind": "other", "scopes": {}}))
    with pytest.raises(Invalid):
        seed(MemorySettings(), f)
    assert not seed(MemorySettings(), tmp_path / "missing.json")
