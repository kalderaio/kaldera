"""Command line: follow SeedLink and post events, or replay an archived window and print them."""

from __future__ import annotations

import argparse
import json
import logging
import os
import time

from kaldera import Client
from kaldera.lease import from_env
from kaldera.runtime import follow_seedlink, replay_records, serve_health
from kaldera.settings import VolcanoSettings
from obspy import Trace

from . import __doc__ as package_doc
from .events import PickStore, post, to_event
from .model import load_model
from .volcanoes import VolcanoPickers


def main() -> None:
    """Follow SeedLink, or replay a window."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    p = argparse.ArgumentParser(description=(package_doc or "mlpicker").split("\n")[0])
    p.add_argument("--replay", nargs=2, metavar=("START", "END"))
    a = p.parse_args()
    client = Client()
    weights = os.environ.get("MLPICKER_WEIGHTS", "instance")
    pickers = VolcanoPickers(load_model(weights, int(os.environ.get("MLPICKER_THREADS", "2"))))
    settings = VolcanoSettings(client)
    settings.on_change = lambda _change: pickers.apply(settings.all())
    if a.replay:
        settings.refresh()
        for ch in sorted({p.channels for p in pickers.plans.values()}):
            for tr in replay_records(client, a.replay[0], a.replay[1], ch):
                for vid, events in pickers.feed(tr):
                    for picks in events:
                        print(json.dumps(to_event(vid, picks, weights, ch)))
        return
    leader = from_env().start()
    settings.start()
    serve_health(
        os.environ.get("MLPICKER_HTTP", ":8101"), lambda: not pickers.plans or time.time() - pickers.last_window < 120
    )

    stores: dict[str, PickStore] = {}

    def store(vid: str) -> PickStore:
        ch = pickers.plans[vid].channels
        s = stores.get(vid)
        if s is None or s.channels != ch:
            s = stores[vid] = PickStore(client, vid, weights, ch)
        return s

    def on_trace(tr: Trace) -> None:
        leads = leader.is_leader()
        for vid, events in pickers.feed(tr, infer=leads):
            if leads and vid in pickers.plans and not pickers.plans[vid].associate:
                post(client, vid, events, weights, pickers.plans[vid].channels, store(vid))
        if not leads:
            return
        for vid, final in pickers.take_final():
            if vid in pickers.plans:
                s = store(vid)
                s.store(final)
                s.forget(min(p.time for p in final) - 600)

    follow_seedlink(os.environ.get("MLPICKER_SEEDLINK", "localhost:18000"), pickers.select, on_trace)
