from typing import Any

from kaldera.settings import SettingsChange, VolcanoSettings, enabled_volcanoes


class FakeClient:
    def __init__(self) -> None:
        self.volcanoes_now: list[dict[str, Any]] = []

    def volcanoes(self) -> list[dict[str, Any]]:
        return self.volcanoes_now


def test_reports_added_changed_removed() -> None:
    c = FakeClient()
    seen: list[SettingsChange] = []
    s = VolcanoSettings(c, on_change=seen.append)  # type: ignore[arg-type]
    c.volcanoes_now = [
        {"id": "a", "name": "volcano/a", "rsam": {"enabled": True}},
        {"id": "b", "rsam": {"enabled": False}},
    ]
    assert s.refresh() == SettingsChange(added=["a", "b"])
    assert list(s.enabled("rsam")) == ["a"]
    assert not s.refresh()
    c.volcanoes_now = [{"id": "a", "rsam": {"enabled": False}}, {"id": "c"}]
    ch = s.refresh()
    assert ch == SettingsChange(added=["c"], removed=["b"], changed=["a"])
    assert s.enabled("rsam") == {}
    assert len(seen) == 2
    assert str(ch) == "added c; removed b; changed a"


def test_interval_bounds_and_enabled() -> None:
    assert VolcanoSettings(FakeClient(), every_s=5).every_s == 30  # type: ignore[arg-type]
    assert VolcanoSettings(FakeClient(), every_s=500).every_s == 60  # type: ignore[arg-type]
    on = {"detector": {"enabled": True}}
    assert enabled_volcanoes({"x": on, "y": {}}, "detector") == {"x": on}
