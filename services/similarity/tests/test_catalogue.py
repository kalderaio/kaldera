"""Detections into the catalogue: an analyst's event is only matched; otherwise posted (merged by the SDK)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from similarity.catalogue import CatalogueReporter
from similarity.migrate import MIGRATIONS
from similarity.settings import Tuning
from similarity.store import Channel, Detection, Template

T = datetime(2026, 11, 1, 12, tzinfo=timezone.utc)
TPL = Template(
    "tpl-1",
    "v",
    "stack",
    "family",
    "fam-1",
    None,
    True,
    T,
    15.0,
    100.0,
    "sig",
    [Channel("XX.ST01", "FDSN:XX_ST01_00_H_H_Z", 1.0, np.zeros(450))],
    "r",
    T,
    T,
)
DET = Detection(
    "det-1", "run-1", "tpl-1", "v", "fam-1", T, 0.91, 0.4, 0.05, 1, {"XX.ST01": 0.91}, 1.0, None, "recorded", T
)


class FakeClient:
    def __init__(self, existing: list[dict[str, Any]]) -> None:
        self.existing = existing
        self.posted: list[dict[str, Any]] = []

    def list_events(self, volcano: str, start: datetime, end: datetime) -> list[dict[str, Any]]:
        return self.existing

    def post_automatic(self, body: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        self.posted.append(body)
        return ("merged" if self.existing else "created"), {"id": "ev-new"}


def ev(mode: str, status: str, offset_s: float = 2.0) -> dict[str, Any]:
    t = (T + timedelta(seconds=offset_s)).isoformat()
    return {"id": "ev-old", "time": t, "duration_s": 20, "evaluation_mode": mode, "evaluation_status": status}


def test_created_when_nothing_overlaps() -> None:
    c = FakeClient([])
    assert CatalogueReporter(c)(DET, TPL, Tuning(volcano="v")) == ("created", "ev-new")
    body = c.posted[0]
    assert body["picks"][0]["time"] == "2026-11-01T12:00:01.500Z" and body["picks"][0]["sid"] == "FDSN:XX_ST01_00_H_H_Z"


def test_an_analysts_event_is_matched_not_touched() -> None:
    c = FakeClient([ev("manual", "confirmed")])
    assert CatalogueReporter(c)(DET, TPL, Tuning(volcano="v")) == ("matched", "ev-old")
    assert c.posted == []


def test_an_automatic_event_is_merged_into() -> None:
    c = FakeClient([ev("automatic", "preliminary")])
    assert CatalogueReporter(c)(DET, TPL, Tuning(volcano="v")) == ("merged", "ev-new")


def test_migrations_load_and_pass_lint() -> None:
    ms = MIGRATIONS.load()
    assert [m.version for m in ms] == [1]
