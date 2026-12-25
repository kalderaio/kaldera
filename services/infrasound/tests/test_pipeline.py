"""Arrays processed in blocks behind real time: windows, detections, the catalogue, deferral at the edge."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from synth import T0, VENT, ScriptedWaves, doc, explosion, minutes, tremor

from infrasound.array import angle_diff
from infrasound.pipeline import ArrayProcessor
from infrasound.settings import VolcanoConf, parse
from infrasound.source import SimulatedWaves, sim_events
from infrasound.store import DetectionRow, MemoryStore

CONF = parse("testvolcano", doc())


def processor(waves: object, reported: list[DetectionRow]) -> tuple[ArrayProcessor, MemoryStore]:
    store = MemoryStore()

    def report(d: DetectionRow, conf: VolcanoConf) -> tuple[str, str | None]:
        reported.append(d)
        return "created", f"ev-{len(reported)}"

    return ArrayProcessor(store, waves, lambda vid: VENT, report), store  # type: ignore[arg-type]


def vent_baz(p: ArrayProcessor) -> tuple[float, float]:
    vb = p.layout(CONF, CONF.arrays[0]).vent_bearing()
    assert vb is not None
    return vb


def test_explosion_and_degassing_from_the_vent_off_axis_ignored() -> None:
    reported: list[DetectionRow] = []
    p, store = processor(None, reported)
    baz, dist = vent_baz(p)
    assert 30 < baz < 60 and 3 < dist < 6
    p.waves = ScriptedWaves(
        [
            (T0 + minutes(20), baz, 340.0, explosion(2.0)),
            (T0 + minutes(30), (baz + 120) % 360, 340.0, explosion(2.0)),
            (T0 + minutes(40), baz, 335.0, tremor(0.1, 300)),
        ]
    )
    now = T0 + minutes(61) + timedelta(seconds=60)
    made = p.process(CONF, CONF.arrays[0], now)
    dets = sorted(store.detections(T0, now), key=lambda d: d.onset)
    assert made == 2 and [d.kind for d in dets] == ["explosion", "degassing"]
    ex, dg = dets
    assert abs((ex.onset - (T0 + minutes(20))).total_seconds()) < 2
    assert abs(angle_diff(ex.baz_deg, baz)) < 3 and abs(ex.baz_dev_deg) < 3
    assert ex.velocity_m_s == pytest.approx(340, rel=0.05) and ex.correlation > 0.9
    assert ex.peak_pa == pytest.approx(2.0, rel=0.35) and ex.reduced_pa == pytest.approx(ex.peak_pa * dist, rel=0.01)
    assert abs((ex.onset - ex.origin).total_seconds() - dist * 1000 / ex.velocity_m_s) < 0.1
    assert ex.asr is not None and ex.seismic_um_s is not None and ex.asr > 1000
    assert dg.duration_s >= 200 and dg.asr is not None
    assert [d.id for d in reported] == [ex.id] and store.detection(ex.id).event_id == "ev-1"  # type: ignore[union-attr]
    at, _ = store.cursor("array:IS-A")
    assert at is not None and now - timedelta(seconds=60) - at <= timedelta(seconds=30)
    ws = store.windows("IS-A", T0, now)
    assert len(ws) > 500 and sum(1 for w in ws if w.correlation and w.correlation > 0.8) >= 3
    # Run again with the cursor at the end: nothing new, nothing reported twice.
    store.set_cursor("array:IS-A", T0)
    p.process(CONF, CONF.arrays[0], now)
    assert len(store.detections(T0, now)) == 2 and len(reported) == 1


def test_an_arrival_open_at_the_edge_waits_for_more_data() -> None:
    reported: list[DetectionRow] = []
    p, store = processor(None, reported)
    baz, _ = vent_baz(p)
    p.waves = ScriptedWaves([(T0 + minutes(40), baz, 340.0, tremor(0.1, 300))])
    early = T0 + minutes(42) + timedelta(seconds=60)
    p.process(CONF, CONF.arrays[0], early)
    assert store.detections(T0, early + minutes(60)) == []
    at, _ = store.cursor("array:IS-A")
    assert at is not None and at <= T0 + minutes(40)
    later = T0 + minutes(60)
    p.process(CONF, CONF.arrays[0], later)
    dets = store.detections(T0, later)
    assert [d.kind for d in dets] == ["degassing"] and dets[0].duration_s >= 200


def test_too_few_placed_elements_is_an_error_kept_in_state() -> None:
    bad = parse("testvolcano", doc(arrays=[{"id": "IS-B", "elements": [{"station": f"XX.B0{i}"} for i in range(3)]}]))
    p, _ = processor(ScriptedWaves([]), [])
    assert p.run({"testvolcano": bad}, T0) == 0
    assert "fewer than 3 placed elements" in p.state["IS-B"].error


def test_the_simulation_gives_explosions_from_the_vent() -> None:
    reported: list[DetectionRow] = []
    p, store = processor(SimulatedWaves(), reported)
    baz, dist = vent_baz(p)
    sids = tuple(f"{e['station']}..BDF" for e in doc()["arrays"][0]["elements"])
    evs = sim_events(",".join(sids), baz, dist, T0.timestamp(), (T0 + timedelta(hours=3)).timestamp())
    assert {"explosion", "degassing", "elsewhere"} & {e.kind for e in evs}
    now = T0 + timedelta(hours=3)
    store.set_cursor("array:IS-A", T0)
    conf = parse("testvolcano", doc(processing={"band_hz": [0.5, 5], "window_s": 20, "step_s": 5, "lag_s": 0}))
    for k in range(1, 4):
        p.process(conf, conf.arrays[0], T0 + timedelta(hours=k))
    exp = [d for d in store.detections(T0, now) if d.kind == "explosion"]
    want = [e for e in evs if e.kind == "explosion" and T0.timestamp() + 60 < e.arrival < now.timestamp() - 120]
    assert want and len(exp) >= len(want) - 1
    assert all(d.simulated and abs(d.baz_dev_deg) < 5 for d in exp)
    assert all(d.asr is not None for d in exp)


def test_platform_images_reads_the_sdk_segment_files() -> None:
    from infrasound.source import PlatformImages

    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)

    class FakeClient:
        def segments(self, sid: str, start: datetime, end: datetime, page_size: int) -> list[dict[str, object]]:
            return [{"sid": sid, "start": t0 + timedelta(minutes=i), "sha256": f"h{i}"} for i in range(3)]

    stills = PlatformImages(FakeClient()).stills("FDSN:XX_ST01_CM_Y_I_V", t0, t0 + timedelta(hours=1), 2)
    assert [(s.t, s.sha256) for s in stills] == [(t0, "h0"), (t0 + timedelta(minutes=1), "h1")]
