"""A family's rate jump: counted against its own baseline, recorded when it begins and ends."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone

from similarity.alarms import alarms, new_detections, rates, record
from similarity.settings import Alarm, Tuning
from similarity.store import Detection, EventRow, MemoryStore

NOW = datetime(2026, 11, 20, tzinfo=timezone.utc)
TUNE = Tuning(volcano="v", enabled=True, alarm=Alarm(window_h=6, baseline_days=7, factor=4, min_events=5))


def family_with(times: list[datetime]) -> tuple[MemoryStore, str]:
    store = MemoryStore()
    ids = []
    for i, t in enumerate(times):
        e = EventRow(f"e{i:03d}", "v", t, 10, "VTB", 1.0, 100.0, None, None, None, 1, "sig")
        store.put_event(e, [])
        ids.append(e.id)
    store.save_families("v", {"fam-1": set(ids)}, {}, {"fam-1": ids[0]})
    return store, "fam-1"


def test_steady_family_does_not_alarm_and_a_jump_does() -> None:
    # One event every 6 hours for a week: the baseline is one per window.
    steady = [NOW - timedelta(hours=6 * k + 3) for k in range(29)]
    store, _ = family_with(steady)
    r = rates(store, TUNE, NOW)[0]
    assert r.recent == 1 and r.baseline == 1.0 and not r.firing
    store2, _ = family_with([*steady, *(NOW - timedelta(minutes=10 * k) for k in range(1, 7))])
    r = rates(store2, TUNE, NOW)[0]
    assert r.recent == 7 and r.threshold == 5.0 and r.firing
    store3, _ = family_with([*steady, *(NOW - timedelta(minutes=10 * k) for k in range(1, 4))])
    assert not rates(store3, TUNE, NOW)[0].firing  # 4 is not min_events
    busy = replace(TUNE, alarm=Alarm(6, 7, 10, 5))
    assert not rates(store2, busy, NOW)[0].firing  # 7 < 10 x 1


def test_detections_count_unless_already_members() -> None:
    store, fid = family_with([NOW - timedelta(days=3)])
    for k in range(5):
        store.add_detection(
            Detection(
                f"d{k}",
                "run",
                "tpl",
                "v",
                fid,
                NOW - timedelta(minutes=30 * k + 1),
                0.8,
                0.4,
                0.05,
                3,
                {},
                1.0,
                None,
                "recorded",
                NOW,
            ),
            1.0,
        )
    store.add_detection(
        Detection(
            "dm", "run", "tpl", "v", fid, NOW - timedelta(days=3), 0.9, 0.4, 0.05, 3, {}, 1.0, "e000", "matched", NOW
        ),
        1.0,
    )
    r = rates(store, TUNE, NOW)[0]
    assert r.recent == 5 and r.firing
    assert alarms(store, {"v": TUNE}, NOW)[0]["value"] == 5
    assert alarms(store, {"v": replace(TUNE, enabled=False)}, NOW) == []


def test_record_onset_and_end() -> None:
    store, _ = family_with([NOW - timedelta(minutes=k) for k in range(1, 7)])
    assert record(store, {"v": TUNE}, NOW) == {"v.fam-1"}
    record(store, {"v": TUNE}, NOW + timedelta(minutes=1))
    h = store.alarm_history("v")
    assert len(h) == 1 and h[0].ended_at is None and h[0].peak == 6
    assert record(store, {"v": TUNE}, NOW + timedelta(hours=7)) == set()
    assert store.alarm_history("v")[0].ended_at == NOW + timedelta(hours=7)


def test_a_recorded_detection_of_a_member_or_of_the_same_event_counts_once() -> None:
    t = NOW - timedelta(hours=1)

    def det(i: str, at: datetime, tpl: str = "tpl") -> Detection:
        return Detection(i, "run", tpl, "v", "fam-1", at, 0.9, 0.4, 0.05, 3, {}, 1.0, None, "recorded", NOW)

    dets = [
        det("on-member", t + timedelta(seconds=0.4)),
        det("new", t + timedelta(minutes=10)),
        det("same-new", t + timedelta(minutes=10, seconds=1), "tpl-2"),
        det("other", t + timedelta(minutes=20)),
    ]
    assert [d.id for d in new_detections([t], dets)] == ["new", "other"]
