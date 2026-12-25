"""A run end to end: records with instrument response through the data path, Green's functions from the cache,
the inversion, the moment tensor posted to the event in the contract's shape, and the fits kept."""

from __future__ import annotations

import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from conftest import TRUE, FakeClient, FakeSource, event, tune

from momenttensor import decompose
from momenttensor.library import Library
from momenttensor.runner import Runner
from momenttensor.store import MemoryStore, Run
from momenttensor.worker import Worker

MT_KEYS = {
    "origin_id",
    "tensor",
    "scale",
    "units",
    "scalar_moment_nm",
    "mw",
    "double_couple",
    "clvd",
    "iso",
    "nodal_plane_1",
    "nodal_plane_2",
    "p_axis",
    "t_axis",
    "n_axis",
    "variance_reduction",
    "misfit",
    "stations",
    "band_hz",
    "greens_function_model",
    "inversion_type",
    "source_time_function",
    "uncertainty",
    "run_id",
    "method",
    "evaluation_mode",
    "evaluation_status",
}


def queue(store: MemoryStore, options: dict[str, Any] | None = None, automatic: bool = False) -> Run:
    r = Run(
        "mtr_1",
        "ev1",
        "main",
        "testvolcano",
        "analyst@example.org",
        datetime.now(timezone.utc),
        options or {},
        automatic=automatic,
        origin_id="or1",
    )
    store.put_run(r)
    return r


def test_a_run_recovers_the_tensor_and_posts_it(library: Library) -> None:
    t = tune()
    store, client = MemoryStore(), FakeClient([event()])
    w = Worker(store, client, Runner(FakeSource(library, t), library), lambda: {"testvolcano": t})
    queue(store)
    assert w.drain(threading.Event()) == 1
    r = store.run("mtr_1")
    assert r is not None and r.status == "done", r and r.error
    assert r.moment_tensor_id == "mt1" and r.benchmark and r.benchmark["seconds"] > 0
    ((eid, body),) = client.posted
    assert eid == "ev1" and set(body) == MT_KEYS
    assert body["origin_id"] == "or1" and body["run_id"] == "mtr_1" and body["units"] == "N·m"
    assert body["evaluation_mode"] == "manual" and body["inversion_type"] == "deviatoric"
    assert body["greens_function_model"].startswith("testmodel-v2/")
    tensor = [body["tensor"][k] * body["scale"] for k in ("mrr", "mtt", "mpp", "mrt", "mrp", "mtp")]
    got = decompose.from_use(np.array(tensor))
    err = np.linalg.norm(got - TRUE) / np.linalg.norm(TRUE)
    print(
        f"\nthrough the data path: |dM|/|M| {err:.3f}, VR {body['variance_reduction']}%, Mw {body['mw']}, "
        f"DC {body['double_couple']}, planes {body['nodal_plane_1']} {body['nodal_plane_2']}"
    )
    assert err < 0.1
    assert body["double_couple"] > 0.9 and body["variance_reduction"] > 85
    assert abs(body["mw"] - decompose.mw(5e13)) < 0.05
    assert abs(abs(body["iso"]) + abs(body["clvd"]) + body["double_couple"] - 1) < 1e-3
    assert len(body["stations"]) == 5 and all(s["components"] == "ZRT" for s in body["stations"])
    assert body["stations"][0]["sid"] == "FDSN:XX_S0__H_H"
    assert len(body["uncertainty"]["components"]) == 6
    fits = store.fits("mtr_1")
    assert len(fits) == 15 and {f.component for f in fits} == {"Z", "R", "T"}
    assert all(len(f.observed) == len(f.synthetic) <= 400 for f in fits)
    assert r.result is not None and r.result["id"] == "mt1"


def test_too_few_stations_fails_the_run(library: Library) -> None:
    t = tune()
    src = FakeSource(library, t)
    src.missing = {"XX.S0", "XX.S1", "XX.S2"}
    store, client = MemoryStore(), FakeClient([event()])
    w = Worker(store, client, Runner(src, library), lambda: {"testvolcano": t})
    queue(store)
    w.drain(threading.Event())
    r = store.run("mtr_1")
    assert r is not None and r.status == "failed" and "usable data" in r.error
    assert not client.posted


def test_options_choose_stations_model_and_type(library: Library) -> None:
    t = tune()
    store, client = MemoryStore(), FakeClient([event()])
    w = Worker(store, client, Runner(FakeSource(library, t), library), lambda: {"testvolcano": t})
    queue(store, {"stations": ["XX.S1", "XX.S2", "XX.S3"], "inversion_type": "double_couple"}, automatic=True)
    w.drain(threading.Event())
    r = store.run("mtr_1")
    assert r is not None and r.status == "done", r and r.error
    body = client.posted[0][1]
    assert [s["sid"].split("_")[1] for s in body["stations"]] == ["S1", "S2", "S3"]
    assert body["inversion_type"] == "double_couple" and body["double_couple"] == 1
    assert body["evaluation_mode"] == "automatic"
    assert "uncertainty" not in body  # fewer than four stations: no jackknife


def test_a_gone_event_or_unknown_model_fails_cleanly(library: Library) -> None:
    t = tune()
    store, client = MemoryStore(), FakeClient([])
    w = Worker(store, client, Runner(FakeSource(library, t), library), lambda: {"testvolcano": t})
    queue(store)
    w.drain(threading.Event())
    r = store.run("mtr_1")
    assert r is not None and r.status == "failed" and r.error == "the event is gone"
    store2, client2 = MemoryStore(), FakeClient([event()])
    w2 = Worker(store2, client2, Runner(FakeSource(library, t), library), lambda: {"testvolcano": t})
    queue(store2, {"model": "nonesuch"})
    w2.drain(threading.Event())
    r2 = store2.run("mtr_1")
    assert r2 is not None and r2.status == "failed" and "unknown velocity model" in r2.error


def test_the_cache_is_reused(tmp_path: Path) -> None:
    t = tune()
    for computed in (1, 0):
        lib = Library(tmp_path)
        store, client = MemoryStore(), FakeClient([event()])
        queue(store)
        Worker(store, client, Runner(FakeSource(lib, t), lib), lambda: {"testvolcano": t}).drain(threading.Event())
        assert lib.computed == computed
        assert store.run("mtr_1").status == "done"  # type: ignore[union-attr]
    files = list(tmp_path.rglob("*.npy"))
    assert len(files) == 1 and files[0].stat().st_size < 4 << 20
